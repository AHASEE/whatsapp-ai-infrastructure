"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { createRequire } = require("node:module");
const { setTimeout: delay } = require("node:timers/promises");
const { exactKeys } = require("./engine");

const TOOL = "create_whatsapp_group";
const ORIGIN = "https://web.whatsapp.com";
const UI_TIMEOUT = 300000;
const VERIFY_TIMEOUT = 15000;
const MANUAL_VERIFY_TIMEOUT = 120000;

// Fixed, actionable diagnostics. Never echo raw Playwright errors: they can
// contain profile paths, URLs, contact names or page contents.
const DIAGNOSTICS = Object.freeze({
  PLAYWRIGHT_MISSING: "Playwright could not be loaded from PROJECT_ROOT. Install the automation repository dependencies (npm ci, or npm install if there is no lockfile).",
  PROFILE_ERROR: "The dedicated WhatsApp browser profile could not be opened. Check local permissions and close other agent processes.",
  CHROME_START: "Google Chrome could not be started. Check that Chrome is installed and another agent is not using its browser profile.",
  WHATSAPP_LOAD: "Chrome started but WhatsApp Web could not be loaded. Check that https://web.whatsapp.com opens in your regular Chrome browser.",
  PAGE_CHANGED: "The browser was closed or left WhatsApp Web. Restart the task after checking your browser.",
  WHATS_NEW_POPUP: "The WhatsApp release-notes popup could not be dismissed automatically. Close that popup manually before starting again.",
  LOGIN_OR_NEW_CHAT: "WhatsApp login or the New chat control was not detected within five minutes. Scan the QR code and keep WhatsApp Web open in English.",
  GROUP_ALREADY_ACTIVE: "A matching group or existing group wizard is already active. Check WhatsApp before attempting creation again.",
  NEW_CHAT_CONTROL: "The New chat control could not be opened safely. The WhatsApp Web layout may have changed.",
  NEW_GROUP_CONTROL: "The New group menu item could not be found or opened safely. The WhatsApp Web layout may have changed.",
  GROUP_FORM: "The group subject field did not appear within five minutes. In the open WhatsApp window, open New chat > New group, select opted-in participants and click Next. If you already did that, the WhatsApp Web layout may have changed.",
  GROUP_NAME: "The group subject could not be filled or confirmed.",
  CREATE_CONTROL: "The final Create group control was missing, ambiguous, or disabled. No group was submitted. The WhatsApp Web layout may have changed.",
  FORM_CHANGED: "The group form changed after the final approval. Check the group name and controls.",
  OPEN: "The browser could not be opened.",
  WIZARD: "The New group wizard could not be opened.",
  PREPARE: "The group form could not be prepared.",
  APPROVAL: "The final approval could not be processed."
});

class GroupError extends Error {
  constructor(code) { super(code); this.code = code; }
}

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
async function runInteractiveGroup({ ui, groupName, signal, requestApproval, onProgress = () => {}, onCheckpoint=()=>{} }) {
  let submissionState = "none", manualSubmission = false, stage = "OPEN", controlCode = "UNKNOWN";
  function unverified() {
    const description = submissionState === "manual_wait"
      ? "MANUAL_VERIFY_UNCONFIRMED: Manual Create was requested; the agent did not click. The group header was not confirmed."
      : submissionState === "auto_verify"
        ? "AUTO_VERIFY_UNCONFIRMED: The automatic click returned, but the matching group header was not confirmed."
        : "AUTO_CLICK_UNCONFIRMED: The automatic click did not return successfully. It may have reached WhatsApp.";
    return outcome("unverified", description + " [Control: " + controlCode + "] Check WhatsApp manually; the agent will not retry.");
  }
  try {
    checkAbort(signal);
    onProgress("Opening WhatsApp Web. Scan the QR code with your authorized account if needed.");
    await ui.open(signal);
    checkAbort(signal);
    onCheckpoint("browser_opened");
    stage = "WIZARD";
    onProgress("Waiting for WhatsApp login. Scan the QR code if shown and keep Chrome open.");
    const navigation = await ui.openWizard(groupName, signal, onProgress);
    checkAbort(signal);
    if (navigation === "manual") {
      onProgress("Manual navigation needed: in the open WhatsApp window, click New chat > New group (or New group in the current menu), select only opted-in participants, and click Next. The agent is waiting for the group subject field. Do not click Create yourself.");
    } else {
      onProgress("In WhatsApp, manually select only people who opted in to this specific group, then click Next. Do not click Create yourself.");
    }
    stage = "PREPARE";
    manualSubmission = (await ui.prepareName(groupName, signal, onProgress)) === "manual";
    // The browser adapter exposes only a fixed code, never DOM content.
    if (typeof ui.createDiagnostic === "function") {
      const code = ui.createDiagnostic();
      if (typeof code === "string" && /^[A-Z_]{1,50}$/.test(code)) controlCode = code;
    }
    checkAbort(signal);
    onCheckpoint("group_form_prepared");
    onProgress(manualSubmission
      ? "Group name confirmed. Automatic Create control not found. Review the group in WhatsApp and approve the manual submission here first. Do not create yet."
      : "Review the selected participants and group name in WhatsApp, then return here for the final approval.");
    stage = "APPROVAL";
    const approved = await requestApproval({
      name: TOOL,
      arguments: { groupName, action: manualSubmission ? "manual_create_group" : "create_group", participants: "manually selected in WhatsApp", control: controlCode },
      description: "Approve only if you reviewed the exact group name and every selected participant explicitly opted in to this specific group. " +
        (manualSubmission ? "You will click Create yourself after approval; the agent will only observe the result." : "This will click Create once in WhatsApp, using your logged-in account.")
    });
    checkAbort(signal);
    if (approved !== true) return outcome("denied", "Final approval was not granted. The agent did not click Create.");
    stage = "FORM_CHANGED";
    await ui.checkReady(groupName, signal, manualSubmission);
    checkAbort(signal);
    onCheckpoint("form_rechecked_after_approval");
    // After manual instructions or an automatic click, submission may have
    // happened even if verification fails or cancellation arrives.
    if (manualSubmission) {
      submissionState = "manual_wait";
      onProgress("Final approval received. In WhatsApp, click the green Create button or checkmark once yourself. The agent will verify the group header for up to two minutes.");
    } else {
      submissionState = "auto_click";
      onProgress("Submitting the approved group once, then checking WhatsApp's result.");
      await ui.submit(signal, groupName);
      submissionState = "auto_verify";
    }
    checkAbort(signal);
    if (await ui.verify(groupName, signal, manualSubmission)) {
      checkAbort(signal);
      onCheckpoint("group_header_verified");
      return outcome("completed", "WhatsApp displayed the group header for " + groupName +
        (manualSubmission ? " after manual creation." : " after Create.") +
        " Check the group and its members in WhatsApp; membership was not independently verified.");
    }
    return unverified();
  } catch (error) {
    if (submissionState === "auto_click" && error instanceof GroupError && ["FORM_CHANGED", "CREATE_CONTROL"].includes(error.code)) {
      return outcome("tool_error", "WhatsApp [PRECLICK_" + error.code + "]: The form or control changed before dispatch. The agent did not click Create.");
    }
    if (submissionState !== "none") return unverified();
    if (signal?.aborted) return outcome("cancelled", "Task cancelled before the agent clicked Create.");
    const code = error instanceof GroupError && Object.hasOwn(DIAGNOSTICS, error.code) ? error.code : stage;
    return outcome("tool_error", "WhatsApp [" + code + "]: " + DIAGNOSTICS[code] + " The agent did not click Create.");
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
  let context, page, popupClickAttempted = false, controlCode = "NOT_CHECKED";
  // Union exact accessible labels with explicit title/placeholder variants.
  // Never use global generic checkmark icons, arbitrary editable fields or first().
  const nameBox = () => page.getByRole("textbox", { name: /^(?:group name|group subject|subject|type group subject here)(?: \(optional\))?$/i })
    .or(page.locator('[contenteditable="true"][aria-label="Group subject" i], [contenteditable="true"][aria-placeholder="Type group subject here" i], [contenteditable="true"][data-placeholder="Group subject" i], input[placeholder="Group subject" i], input[placeholder="Group name" i]'))
    .filter({ visible: true });
  const createButton = () => page.getByRole("button", { name: /^(?:create new group|create group|create)$/i })
    .or(page.locator('button[title="Create group" i], [role="button"][title="Create group" i], button[aria-label="Create group" i], [role="button"][aria-label="Create group" i], button[title="Create new group" i], [role="button"][title="Create new group" i]'))
    .filter({ visible: true });
  const groupHeader = name => page.locator("#main header").getByText(name, { exact: true });
  function checkOrigin() {
    if (!page || page.isClosed() || new URL(page.url()).origin !== ORIGIN) throw new GroupError("PAGE_CHANGED");
  }
  async function waitFor(check, signal, code, timeout = UI_TIMEOUT) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      checkAbort(signal);
      checkOrigin();
      if (await check()) return;
      await delay(250, undefined, { signal });
    }
    throw new GroupError(code);
  }
  async function click(locator, signal) {
    checkAbort(signal);
    checkOrigin();
    if (!await oneVisible(locator)) throw new Error("Ambiguous or missing control.");
    checkAbort(signal);
    await locator.click({ timeout: 4000 });
  }
  const whatsNewTitle = () => page.getByText(/^What['’]s new on WhatsApp Web$/i).filter({ visible: true });
  async function dismissWhatsNew(signal, onProgress) {
    checkAbort(signal);
    checkOrigin();
    const title = whatsNewTitle();
    if (!await title.count()) return false;

    // Only the informational popup shown by the user. Scope the action to
    // its dialog, never click a global Continue button, grant permissions,
    // accept terms, or dismiss arbitrary dialogs.
    let dialog = page.locator('dialog, [role="dialog"], [aria-modal="true"]')
      .filter({ has: title }).filter({ visible: true });
    if (!await dialog.count()) {
      dialog = page.locator('[data-animate-modal-popup="true"]')
        .filter({ has: title }).filter({ visible: true });
    }
    if (!await dialog.count() && await oneVisible(title)) {
      // Some versions omit dialog semantics. Match the nearest small
      // container with the exact heading and the release-note text shown
      // in this popup, not a generic ancestor of an unrelated Continue.
      const container = title.locator('xpath=ancestor::div[.//*[normalize-space(.)="Links in polls are now clickable."] and .//*[normalize-space(.)="Continue"]][1]').filter({ visible: true });
      if (await oneVisible(container)) {
        const box = await container.boundingBox({ timeout: 1000 }).catch(() => null);
        if (box && box.width <= 720 && box.height <= 1000) dialog = container;
      }
    }
    let clicked = false;
    if (!popupClickAttempted && await oneVisible(title) && await oneVisible(dialog)) {
      let control = dialog.getByRole("button", { name: /^Continue$/i }).filter({ visible: true });
      if (!await control.count()) control = dialog.getByText("Continue", { exact: true }).filter({ visible: true });
      if (await oneVisible(control)) {
        onProgress("Dismissing the WhatsApp What's new information popup.");
        popupClickAttempted = true;
        try { await click(control, signal); clicked = true; } catch { /* No repeat click. */ }
      }
    }
    checkAbort(signal);
    checkOrigin();
    if (!clicked || await title.count()) {
      onProgress("If the What's new on WhatsApp Web popup is still visible, close it or click Continue. Waiting for it to disappear.");
    }
    await waitFor(async () => !(await title.count()), signal, "WHATS_NEW_POPUP", 120000);
    return true;
  }
  async function nameMatches(name) {
    const field = nameBox();
    if (!await oneVisible(field)) return false;
    const value = await field.evaluate(el => typeof el.value === "string" ? el.value : (el.innerText ?? el.textContent), undefined, { timeout: 3000 });
    // Contenteditable fields can contain zero-width rendering markers.
    return typeof value === "string" && value.replace(/[\u200b\u200e\u200f\u2060\ufeff]/g, "").trim() === name;
  }
  async function findCreateControl() {
    const accepted = (code, locator) => { controlCode = code; return locator; };
    const rejected = code => { controlCode = code; return null; };
    const named = createButton();
    // An ambiguous or disabled broad label is NOT permission to click it,
    // but it must not prevent the more precise, form-scoped SVG lookup.
    // This was the cause of the user's NAMED_CREATE_AMBIGUOUS_OR_DISABLED
    // result on the live UI.
    if (await oneVisible(named) && await named.isEnabled()) {
      return accepted("NAMED_CREATE", named);
    }

    const field = nameBox();
    if (!await oneVisible(field)) return rejected("SUBJECT_MISSING_OR_AMBIGUOUS");
    const svgPath = './/span[@aria-hidden="true"]/*[local-name()="svg"][./*[local-name()="title" and normalize-space(.)="ic-check"]]';
    async function smallPanel(candidate) {
      if (!await oneVisible(candidate)) return false;
      const box = await candidate.boundingBox({timeout:1000}).catch(()=>null);
      return !!box && box.width > 0 && box.height > 0 && box.width <= 900 && box.height <= 1200;
    }
    // Keep the New group heading + subject + exact icon path for versions
    // that put the title inside the same column.
    let panel = field.locator('xpath=ancestor::*[self::div or self::section or self::form][.//*[normalize-space(.)="New group"] and (.//*[@data-icon="checkmark-medium" or @data-icon="checkmark"] or ' + svgPath + ')][1]').filter({visible:true});
    const headingPanel = await smallPanel(panel) &&
      await oneVisible(panel.getByText("New group",{exact:true}).filter({visible:true}));
    if (headingPanel) {
      const iconButton = panel.locator('button:has([data-icon="checkmark-medium"]), [role="button"]:has([data-icon="checkmark-medium"]), button:has([data-icon="checkmark"]), [role="button"]:has([data-icon="checkmark"])').filter({visible:true});
      if (await oneVisible(iconButton) && await iconButton.isEnabled()) {
        return accepted("LEGACY_CHECKMARK_BUTTON",iconButton);
      }
      // Do not abort exact SVG detection because the older icon selector
      // matches zero, multiple or disabled elements.
    }

    // On the observed UI the header can be a sibling of the form body.
    // In that case require a unique visible New group heading on the page,
    // then scope the exact ic-check to a SMALL ancestor of the subject
    // containing the Group permissions label. No global icon clicks.
    if (!headingPanel || !await oneVisible(panel.getByText("Group permissions",{exact:true}).filter({visible:true}))) {
      if (!await oneVisible(page.getByText("New group",{exact:true}).filter({visible:true}))) return rejected("NEW_GROUP_HEADING_MISSING_OR_AMBIGUOUS");
      panel = field.locator('xpath=ancestor::*[self::div or self::section or self::form][.//*[normalize-space(.)="Group permissions"] and ' + svgPath + '][1]').filter({visible:true});
      if (!await smallPanel(panel)) return rejected("SUBJECT_PERMISSION_PANEL_NOT_FOUND");
    }
    if (!await oneVisible(panel.getByText("Group permissions",{exact:true}).filter({visible:true}))) return rejected("GROUP_PERMISSIONS_MISSING_OR_AMBIGUOUS");
    const svgIcon = panel.locator('xpath=' + svgPath).filter({visible:true});
    if (!await oneVisible(svgIcon)) return rejected("SVG_ICON_MISSING_OR_AMBIGUOUS");
    const svgButton = panel.locator('xpath=.//*[self::button or @role="button"][' + svgPath + ']').filter({visible:true});
    const wrapperCount = await svgButton.count();
    if (wrapperCount === 1) {
      return await oneVisible(svgButton) && await svgButton.isEnabled()
        ? accepted("SVG_BUTTON",svgButton) : rejected("SVG_BUTTON_DISABLED");
    }
    if (wrapperCount > 1) {
      // Nested role=button wrappers may refer to the same exact SVG.
      // Use only its closest real button/role=button, intersected with
      // the already scoped candidate set; never select by list order.
      const closest = svgIcon.locator('xpath=ancestor::*[self::button or @role="button"][1]').and(svgButton);
      return await oneVisible(closest) && await closest.isEnabled()
        ? accepted("SVG_NEAREST_BUTTON",closest) : rejected("SVG_BUTTON_AMBIGUOUS_OR_DISABLED");
    }
    const iconBox = await svgIcon.boundingBox({timeout:1000}).catch(()=>null);
    return iconBox && iconBox.width > 0 && iconBox.width <= 48 && iconBox.height > 0 && iconBox.height <= 48 && await svgIcon.isEnabled()
      ? accepted("SVG_ICON",svgIcon) : rejected("SVG_ICON_NOT_ACTIONABLE");
  }
  return {
    createDiagnostic: () => controlCode,
    // Internal access for the local group-management adapter only.
    managementPage: () => page,
    dismissReleaseNotes: (signal, onProgress) => dismissWhatsNew(signal, onProgress),
    async open(signal) {
      checkAbort(signal);
      // Use only the separately installed, trusted local automation dependency.
      let chromium;
      try {
        const requireLocal = createRequire(path.join(path.resolve(whatsappRoot), "package.json"));
        ({ chromium } = requireLocal("playwright"));
        if (!chromium || typeof chromium.launchPersistentContext !== "function") throw new Error("Missing chromium");
      } catch { throw new GroupError("PLAYWRIGHT_MISSING"); }
      try {
        fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
        // Windows path comparisons must account for case-insensitive paths.
        if (path.relative(path.resolve(profileDir), fs.realpathSync(profileDir)) !== "") throw new Error("Invalid profile");
      } catch { throw new GroupError("PROFILE_ERROR"); }
      try {
        context = await chromium.launchPersistentContext(profileDir, {
          channel: "chrome", headless: false, viewport: null, timeout: 30000
        });
      } catch { throw new GroupError("CHROME_START"); }
      checkAbort(signal);
      try {
        page = context.pages()[0] || await context.newPage();
        await page.goto(ORIGIN + "/", { waitUntil: "domcontentloaded", timeout: 30000 });
      } catch { throw new GroupError("WHATSAPP_LOAD"); }
      checkAbort(signal);
    },
    async openWizard(groupName, signal, onProgress) {
      const newChat = page.getByRole("button", { name: /^new chat$/i })
        .or(page.locator('button[title="New chat" i], [role="button"][title="New chat" i], button[aria-label="New chat" i], [role="button"][aria-label="New chat" i]'))
        .filter({ visible: true });
      await waitFor(async () => {
        await dismissWhatsNew(signal, onProgress);
        return oneVisible(newChat);
      }, signal, "LOGIN_OR_NEW_CHAT");
      if (await groupHeader(groupName).filter({ visible: true }).count() || await nameBox().count()) throw new GroupError("GROUP_ALREADY_ACTIVE");
      onProgress("WhatsApp login detected. Opening New chat and New group.");
      // Navigation failures are recoverable with manual help. Never force
      // clicks or retry an uncertain click. Keep the page open and wait for
      // the user to reach the exact group creation form themselves.
      try {
        // An informational popup may mount just after the logged-in controls.
        // A trial click checks actionability without dispatching a click.
        await dismissWhatsNew(signal, onProgress);
        try { await newChat.click({ trial: true, timeout: 4000 }); }
        catch (error) {
          if (!await dismissWhatsNew(signal, onProgress)) throw error;
        }
        await click(newChat, signal);
        const newGroup = page.getByText("New group", { exact: true }).filter({ visible: true });
        await waitFor(() => oneVisible(newGroup), signal, "NEW_GROUP_CONTROL", 15000);
        await click(newGroup, signal);
        return "automatic";
      } catch (error) {
        checkAbort(signal);
        checkOrigin();
        if (error instanceof GroupError && error.code === "WHATS_NEW_POPUP") throw error;
        return "manual";
      }
    },
    async prepareName(name, signal, onProgress) {
      // Some WhatsApp versions enable/render Create only after the subject is
      // set. Wait for the subject independently, fill it, then verify Create.
      await waitFor(() => oneVisible(nameBox()), signal, "GROUP_FORM");
      checkAbort(signal);
      if (await groupHeader(name).filter({ visible: true }).count()) throw new GroupError("GROUP_ALREADY_ACTIVE");
      try { await nameBox().fill(name, { timeout: 4000 }); }
      catch { throw new GroupError("GROUP_NAME"); }
      await waitFor(() => nameMatches(name), signal, "GROUP_NAME", 15000);
      onProgress("Group name confirmed. Looking for the final Create control.");
      try {
        await waitFor(async () => !!(await findCreateControl()), signal, "CREATE_CONTROL", 15000);
      } catch (error) {
        checkAbort(signal);
        checkOrigin();
        if (!(error instanceof GroupError) || error.code !== "CREATE_CONTROL") throw error;
        if (!await nameMatches(name)) throw new GroupError("GROUP_NAME");
        return "manual";
      }
      return "automatic";
    },
    async checkReady(name, signal, manualSubmission) {
      checkAbort(signal);
      checkOrigin();
      if (!await nameMatches(name) || await groupHeader(name).filter({visible:true}).count()) throw new GroupError("FORM_CHANGED");
      if (!manualSubmission && !await findCreateControl()) throw new GroupError("FORM_CHANGED");
    },
    async submit(signal, name) {
      checkAbort(signal);
      checkOrigin();
      if (!await nameMatches(name)) throw new GroupError("FORM_CHANGED");
      const control = await findCreateControl();
      if (!control) throw new GroupError("CREATE_CONTROL");
      await click(control, signal);
    },
    async verify(name, signal, manualSubmission) {
      await waitFor(async () => !(await nameBox().count()) && await oneVisible(groupHeader(name).filter({ visible: true })), signal, "CREATE_CONTROL", manualSubmission ? MANUAL_VERIFY_TIMEOUT : VERIFY_TIMEOUT);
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

function createManagementSession(options) {
  const ui = createBrowserUI(options);
  return { open:ui.open, close:ui.close, page:ui.managementPage, dismissReleaseNotes:ui.dismissReleaseNotes };
}

module.exports = { TOOL, groupArgs, createGroupRunner, runInteractiveGroup, createManagementSession };
