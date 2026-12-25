"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { setTimeout: delay } = require("node:timers/promises");
const { exactKeys } = require("./engine");

const TOOL = "create_whatsapp_group";
const ORIGIN = "https://web.whatsapp.com";
const UI_TIMEOUT = 180000;
const VERIFY_TIMEOUT = 15000;

function groupArgs(args) {
  if (!exactKeys(args, ["groupName"]) || typeof args.groupName !== "string") {
    throw new Error("Only groupName is accepted.");
  }
  const name = args.groupName.trim();
  if (!name || name.length > 80 || /[\p{C}\r\n]/u.test(name) ||
      /https?:|www\.|@|(?:\d[\s()+.-]*){7,}/i.test(name)) {
    throw new Error("Invalid group name.");
  }
  return { groupName: name };
}

function checkAbort(signal) {
  if (signal?.aborted) throw new Error("Cancelled.");
}

function outcome(status, message) {
  return { status, message };
}

// All user-visible results are generated locally; no DOM contents or contacts
// are passed to the model. There is exactly one possible submission.
async function runInteractiveGroup({ ui, groupName, signal, requestApproval, onProgress = () => {} }) {
  let clicked = false;
  try {
    checkAbort(signal);
    onProgress("Opening WhatsApp Web. Scan the QR code with your authorized account if needed.");
    await ui.open(signal);
    checkAbort(signal);
    onProgress("Opening the new group wizard.");
    await ui.openWizard(groupName, signal);
    checkAbort(signal);
    onProgress("In WhatsApp, manually select only people who opted in to this specific group, then click Next. Do not click Create yourself.");
    await ui.prepareName(groupName, signal);
    checkAbort(signal);
    onProgress("Review the selected participants and group name in WhatsApp, then return here for the final approval.");
    const approved = await requestApproval({
      name: TOOL,
      arguments: { groupName, action: "create_group", participants: "manually selected in WhatsApp" },
      description: "Approve only if you reviewed the exact group name and every selected participant explicitly opted in to this specific group. This will click Create once in WhatsApp, using your logged-in account."
    });
    checkAbort(signal);
    if (approved !== true) return outcome("denied", "Final approval was not granted. The agent did not click Create.");
    await ui.checkReady(groupName, signal);
    checkAbort(signal);
    onProgress("Submitting the approved group once, then checking WhatsApp's result.");
    // Mark as potentially submitted before the click, because a click can
    // reach WhatsApp even if Playwright later throws or the user cancels.
    clicked = true;
    await ui.submit(signal);
    checkAbort(signal);
    if (await ui.verify(groupName, signal)) {
      return outcome("completed", "WhatsApp displayed the group header for " + groupName +
        " after Create. Check the group and its members in WhatsApp; membership was not independently verified.");
    }
    return outcome("unverified", "Create was submitted, but the new group could not be confirmed. Check WhatsApp manually before attempting anything again.");
  } catch {
    if (clicked) return outcome("unverified", "Create may have been submitted. Check WhatsApp manually; the agent will not retry.");
    if (signal?.aborted) return outcome("cancelled", "Task cancelled before the agent clicked Create.");
    return outcome("tool_error", "The group wizard could not be prepared (login, browser, timeout or unexpected WhatsApp UI). The agent did not click Create.");
  } finally {
    try { await ui.close(); } catch { /* No raw browser errors or private data in results. */ }
  }
}

async function oneVisible(locator) {
  const matches = await locator.count();
  if (matches !== 1) return false;
  return locator.isVisible();
}

function createBrowserUI({ whatsappRoot, profileDir }) {
  let context, page;
  const nameBox = () => page.getByRole("textbox", { name: /^(?:group name|group subject|subject)(?: \(optional\))?$/i });
  const createButton = () => page.getByRole("button", { name: /^(?:create group|create)$/i });
  const groupHeader = name => page.locator("#main header").getByText(name, { exact: true });
  function checkOrigin() {
    if (!page || new URL(page.url()).origin !== ORIGIN) throw new Error("Unexpected page.");
  }
  async function waitFor(check, signal, timeout = UI_TIMEOUT) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      checkAbort(signal);
      checkOrigin();
      if (await check()) return;
      await delay(250, undefined, { signal });
    }
    throw new Error("UI timed out.");
  }
  async function click(locator, signal) {
    checkAbort(signal);
    checkOrigin();
    if (!await oneVisible(locator)) throw new Error("Ambiguous or missing control.");
    checkAbort(signal);
    await locator.click({ timeout: 4000 });
  }
  async function ready(name) {
    const field = nameBox(), button = createButton();
    if (!await oneVisible(field) || !await oneVisible(button) || !await button.isEnabled()) return false;
    return (await field.evaluate(el => typeof el.value === "string" ? el.value : el.textContent, undefined, { timeout: 3000 })) === name;
  }
  return {
    async open(signal) {
      checkAbort(signal);
      // Use only the separately installed, trusted local automation dependency.
      const requireLocal = createRequire(path.join(path.resolve(whatsappRoot), "package.json"));
      const { chromium } = requireLocal("playwright");
      fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      if (fs.realpathSync(profileDir) !== path.resolve(profileDir)) throw new Error("Invalid profile directory.");
      context = await chromium.launchPersistentContext(profileDir, {
        channel: "chrome", headless: false, viewport: null, timeout: 30000
      });
      checkAbort(signal);
      page = context.pages()[0] || await context.newPage();
      await page.goto(ORIGIN + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
      checkAbort(signal);
    },
    async openWizard(groupName, signal) {
      const newChat = page.getByRole("button", { name: /^new chat$/i });
      await waitFor(() => oneVisible(newChat), signal);
      if (await oneVisible(groupHeader(groupName)) || await oneVisible(nameBox())) throw new Error("Existing group or wizard is already active.");
      await click(newChat, signal);
      const newGroup = page.getByText("New group", { exact: true });
      await waitFor(() => oneVisible(newGroup), signal, 15000);
      await click(newGroup, signal);
    },
    async prepareName(name, signal) {
      await waitFor(async () => await oneVisible(nameBox()) && await oneVisible(createButton()), signal);
      checkAbort(signal);
      await nameBox().fill(name, { timeout: 4000 });
      if (!await ready(name)) throw new Error("Group form not ready.");
    },
    async checkReady(name, signal) {
      checkAbort(signal);
      checkOrigin();
      if (!await ready(name)) throw new Error("Group form changed.");
    },
    async submit(signal) {
      await click(createButton(), signal);
    },
    async verify(name, signal) {
      await waitFor(async () => !(await nameBox().count()) && await oneVisible(groupHeader(name)), signal, VERIFY_TIMEOUT);
      return true;
    },
    async close() {
      if (context) await context.close();
    }
  };
}

function createGroupRunner({ whatsappRoot, profileDir, uiFactory = createBrowserUI }) {
  return (args, host) => runInteractiveGroup({ ...host, ...args, ui: uiFactory({ whatsappRoot, profileDir }) });
}

module.exports = { TOOL, groupArgs, createGroupRunner, runInteractiveGroup };
