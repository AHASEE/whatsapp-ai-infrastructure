"use strict";

const {setTimeout:delay}=require("node:timers/promises");
const {exactKeys}=require("./engine");
const {groupArgs}=require("./whatsapp-group");

const DESCRIPTION="update_whatsapp_group_description";
const EDIT_HEADING=/^(?:group description|add group description|edit group description|change group description|edit description|add description)$/i;
const OPEN_LABEL=/^(?:add|edit|change|update) (?:group )?description$/i;
const SAVE_LABEL=/^(?:save|done|ok|save description|save group description)$/i;
const DIAGNOSTICS=Object.freeze({
  OPEN:"WhatsApp Web could not be opened.",
  GROUP_SELECTION:"The exact group and its Group info could not be confirmed.",
  DESCRIPTION_EDITOR:"The description editor with a unique text field and Save control could not be confirmed. Open the group's description editor, not its name or permissions.",
  DESCRIPTION_INPUT:"The requested description could not be entered and confirmed in the editor.",
  DESCRIPTION_CHANGED:"The group, description draft or Save control changed after preparation. No Save was clicked.",
  APPROVAL:"The final description approval could not be processed."
});
class DescriptionError extends Error {
  constructor(code){super(code);this.code=code;}
}

function descriptionArgs(args){
  if(!exactKeys(args,["groupName","description"])||typeof args.description!=="string")throw Error("Invalid description arguments.");
  const {groupName}=groupArgs({groupName:args.groupName});
  const description=args.description.trim();
  // Deliberately a short, single-line plain-text MVP, not a contact list or link.
  if(!description||description.length>256||/[\p{C}\r\n<>]/u.test(description)||
    /https?:|www\.|@|(?:\d[\s()+.-]*){7,}|\b(?:gsk_|sk-|ghp_|AIza)[A-Za-z0-9_-]{12,}|\b(?:password|api[_ -]?key|secret|token)\s*[:=]/i.test(description)){
    throw Error("Invalid description.");
  }
  return {groupName,description};
}
function checkAbort(signal){
  if(signal?.aborted)throw Error("Cancelled.");
}
function result(status,message){return {status,message};}

async function runDescriptionUpdate({groupName,description,ui,signal,requestApproval,onProgress=()=>{},onCheckpoint=()=>{}}){
  let stage="OPEN",mayHaveSaved=false;
  const uncertain=()=>result("unverified","Description Save may have been submitted for "+groupName+". The stored description was not independently confirmed. Check WhatsApp manually before starting another task; the agent will not retry.");
  try{
    // Also defend the direct host entry point, not only model dispatch.
    ({groupName,description}=descriptionArgs({groupName,description}));
    checkAbort(signal);
    onProgress("Opening your authorized WhatsApp session.");
    await ui.open(signal);
    checkAbort(signal);
    onCheckpoint("browser_opened");
    stage="GROUP_SELECTION";
    onProgress("Finding the exact existing group "+groupName+" and opening Group info.");
    await ui.waitForGroup(groupName,signal,onProgress,DESCRIPTION);
    checkAbort(signal);
    onCheckpoint("exact_group_context_confirmed");
    stage="DESCRIPTION_EDITOR";
    const prepared=await ui.prepareDescription(groupName,description,signal,onProgress);
    checkAbort(signal);
    if(prepared?.already===true){
      onCheckpoint("description_already_matches");
      return result("completed","The stored group description for "+groupName+" already matches the requested text. No Save was clicked.");
    }
    if(prepared?.ready!==true||!["NAMED_SAVE","SCOPED_CHECK_ICON"].includes(prepared.control))throw new DescriptionError("DESCRIPTION_EDITOR");
    onCheckpoint("description_draft_prepared");
    stage="APPROVAL";
    onProgress("Review the exact group and unsaved description in WhatsApp, then approve in the dashboard. Do not click Save yourself.");
    const approved=await requestApproval({
      name:DESCRIPTION,
      arguments:{groupName,action:"save_group_description",description,control:prepared.control},
      description:"Approve only if you are authorized to edit this exact group and have reviewed the exact replacement description. The agent will click Save once using your logged-in account. No group name, permissions, members or messages will be changed."
    });
    checkAbort(signal);
    if(approved!==true)return result("denied","Final description approval was not granted. The agent did not click Save.");
    stage="DESCRIPTION_CHANGED";
    await ui.checkDescription(groupName,description,prepared.control,signal);
    checkAbort(signal);
    onCheckpoint("description_rechecked_after_approval");
    onProgress("Saving the approved description once and checking the stored value.");
    // A timeout or cancellation after dispatch is uncertain, never a retry.
    mayHaveSaved=true;
    await ui.saveDescription(groupName,description,prepared.control,signal);
    checkAbort(signal);
    if(await ui.verifyDescription(groupName,description,signal)===true){
      checkAbort(signal);
      onCheckpoint("stored_description_verified");
      return result("completed","WhatsApp confirmed the saved description for "+groupName+":\n"+description+"\nNo group name, permissions or members were changed.");
    }
    return uncertain();
  }catch(error){
    if(mayHaveSaved)return uncertain();
    if(signal?.aborted)return result("cancelled","Task cancelled before the agent clicked Save.");
    const code=error instanceof DescriptionError&&Object.hasOwn(DIAGNOSTICS,error.code)?error.code:stage;
    return result("tool_error","WhatsApp ["+code+"]: "+DIAGNOSTICS[code]+" The agent did not click Save.");
  }finally{
    try{await ui.close();}catch{/* Never disclose raw browser data. */}
  }
}

function createDescriptionControls({getPage,sameGroup,checkGroup,checkOrigin,infoHeading,oneVisible,recovery}){
  const page=()=>getPage();
  async function waitFor(check,signal,timeout){
    const until=Date.now()+timeout;
    do{
      checkOrigin(signal);
      const value=await check();
      if(value)return value;
      await delay(250,undefined,{signal});
    }while(Date.now()<until);
    return null;
  }
  async function infoPanel(){
    const heading=infoHeading();
    if(!await oneVisible(heading))return null;
    // Original automation has the dedicated drawer-right test ID.
    const drawer=page().locator('[data-testid="drawer-right"]').filter({has:heading}).filter({visible:true});
    if(await drawer.count())return await oneVisible(drawer)?drawer:null;
    const panel=page().locator('aside,[role="complementary"],[role="dialog"]').filter({has:heading}).filter({visible:true});
    if(await panel.count())return await oneVisible(panel)?panel:null;
    // Bounded ancestor anchored to the exact Group info heading and an
    // explicit description-specific affordance; never the entire chat DOM.
    const bounded=heading.locator('xpath=ancestor::*[self::div or self::section][.//*[normalize-space(.)="Add group description" or normalize-space(.)="Group description" or @aria-label="Edit group description" or @title="Edit group description"]][1]').filter({visible:true});
    if(!await oneVisible(bounded))return null;
    const box=await bounded.boundingBox({timeout:1000}).catch(()=>null);
    return box&&box.width<=900&&box.height<=1200?bounded:null;
  }
  async function opener(){
    // The live Group info drawer has two identical ic-edit icons. The
    // description button has this exact native aria-label, whereas the
    // name button says "Edit group subject". The verified group and
    // Group info heading are already required before calling opener.
    // Do not depend on the changing drawer wrapper or generic edit icon.
    if(!await oneVisible(infoHeading()))return null;
    const native=page().locator('button[type="button"][aria-label="Edit group description"]').filter({visible:true});
    const count=await native.count();
    if(count){
      if(count!==1||!await oneVisible(native)||!await native.isEnabled({timeout:1000}))return null;
      const icon=native.locator('xpath=.//*[local-name()="svg"]/*[local-name()="title" and normalize-space(.)="ic-edit"]');
      if(await icon.count()!==1)return null;
      return native;
    }
    const panel=await infoPanel();
    if(!panel)return null;
    const named=panel.getByRole("button",{name:OPEN_LABEL})
      .or(panel.locator('button[title="Edit group description" i], [role="button"][title="Edit group description" i], button[aria-label="Edit group description" i], [role="button"][aria-label="Edit group description" i]')).filter({visible:true});
    if(await named.count())return await oneVisible(named)&&await named.isEnabled({timeout:1000})?named:null;
    // Exact Add group description is a navigation affordance, never the
    // generic Edit button on the welcome card (that edits permissions).
    const add=panel.getByText("Add group description",{exact:true}).filter({visible:true});
    if(!await oneVisible(add))return null;
    const button=add.locator('xpath=ancestor-or-self::*[self::button or @role="button"][1]').and(panel.locator('button,[role="button"]')).filter({visible:true});
    if(await button.count())return await oneVisible(button)&&await button.isEnabled({timeout:1000})?button:null;
    return add;
  }
  async function editorPanel(){
    const h=page().getByText(EDIT_HEADING).filter({visible:true});
    const dialog=page().locator('dialog,[role="dialog"],[aria-modal="true"]').filter({has:h}).filter({visible:true});
    let panel=null;
    if(await dialog.count()){
      if(!await oneVisible(dialog))return undefined;
      panel=dialog;
    }else{
      // Some versions use a dedicated drawer instead of a modal. Require
      // an explicit edit heading in that drawer, not static group info.
      const editHeading=page().getByText(/^(?:add group description|edit group description|change group description|edit description|add description)$/i).filter({visible:true});
      const drawer=page().locator('[data-testid="drawer-right"],aside,[role="complementary"]').filter({has:editHeading}).filter({visible:true});
      if(!await drawer.count())return null;
      if(!await oneVisible(drawer))return undefined;
      panel=drawer;
    }
    if(!await oneVisible(panel.getByText(EDIT_HEADING).filter({visible:true})))return undefined;
    // A normal Group info drawer can contain an Add group description
    // label, a member-search field or unrelated controls. It is not a
    // description editor unless the distinct edit view is open.
    if(await panel.getByText("Group info",{exact:true}).filter({visible:true}).count())return null;
    return panel;
  }
  async function editor(requireEnabled=false){
    const panel=await editorPanel();
    if(!panel)return null;
    const field=panel.locator('textarea:not([disabled]),input[type="text"]:not([disabled]),[contenteditable="true"]').filter({visible:true});
    if(!await oneVisible(field)||!await field.isEditable({timeout:1000}))return null;
    // Save must be part of this specifically identified editor and no
    // other generic checkmark elsewhere in WhatsApp.
    const named=panel.getByRole("button",{name:SAVE_LABEL}).filter({visible:true});
    if(await named.count()){
      if(!await oneVisible(named)||requireEnabled&&!await named.isEnabled({timeout:1000}))return null;
      return {panel,field,save:named,control:"NAMED_SAVE"};
    }
    const icon=panel.locator('xpath=.//*[self::button or @role="button"][.//*[local-name()="svg"]/*[local-name()="title" and normalize-space(.)="ic-check"]]').filter({visible:true});
    if(!await oneVisible(icon)||requireEnabled&&!await icon.isEnabled({timeout:1000}))return null;
    return {panel,field,save:icon,control:"SCOPED_CHECK_ICON"};
  }
  async function matches(field,description){
    // Return a boolean only. Never return or persist any existing
    // description text, contacts, group membership or chat data.
    return await field.evaluate((el,wanted)=>{
      if(!el.isConnected)return false;
      const value=typeof el.value==="string"?el.value:el.isContentEditable?el.innerText:null;
      const normal=s=>s.replace(/[\u200b\u200e\u200f\u2060\ufeff]/g,"").replace(/\u00a0/g," ").trim();
      return typeof value==="string"&&normal(value)===normal(wanted);
    },description,{timeout:2000})===true;
  }
  async function openEditor(name,signal,manual,onProgress){
    await checkGroup(name,signal);
    let current=await editor();
    if(current)return manual?current:null;
    const panel=recovery?await infoPanel():null;
    const learned=panel?await recovery.discover("description_editor",panel,signal):null;
    if(learned?.locator){
      onProgress("Opening the description editor using UI "+learned.source+".");
      try{
        await recovery.clickNavigation("description_editor",panel,learned,signal,()=>checkGroup(name,signal));
      }catch{/* Never repeat a navigation click without verifying. */}
      current=await waitFor(async()=>{await sameGroup(name,signal);return editor();},signal,5000);
      if(current){
        if(recovery.verified("description_editor",learned.descriptor))onProgress("Description editor verified; locator recorded locally.");
        return current;
      }
      recovery.failed("description_editor",learned.descriptor);
    }else if(!learned?.ambiguous){
      const control=await opener();
      if(control){
        try{
          await checkGroup(name,signal);
          checkOrigin(signal);
          await control.click({timeout:4000});
        }catch{/* Navigation may still have opened the editor. Never retry the click. */}
        current=await waitFor(async()=>{await sameGroup(name,signal);return editor();},signal,5000);
        if(current)return current;
      }
    }
    if(!manual)return null;
    const teaching=panel?await recovery.teach("description_editor",panel,signal).catch(()=>null):null;
    let verified=false;
    try{
      onProgress("In the exact group's Group info, open Add/Edit group description only. Do not type or click Save. Waiting for the description editor and its Save control.");
      current=await waitFor(async()=>{await sameGroup(name,signal);return editor();},signal,300000);
      verified=!!current;
      return current;
    }finally{
      if(teaching&&await teaching.finish(verified))onProgress("Learned manually demonstrated description editor navigation.");
    }
  }
  async function checkDescription(name,description,expectedControl,signal){
    await sameGroup(name,signal);
    const current=await editor(true);
    if(!current||current.control!==expectedControl||!await matches(current.field,description))throw new DescriptionError("DESCRIPTION_CHANGED");
    checkOrigin(signal);
    return current;
  }
  return {
    async prepareDescription(name,description,signal,onProgress){
      const current=await openEditor(name,signal,true,onProgress);
      if(!current)throw new DescriptionError("DESCRIPTION_EDITOR");
      await sameGroup(name,signal);
      if(await matches(current.field,description))return {already:true};
      checkOrigin(signal);
      // Deliberate unsaved draft only, with an explicit scoped Save control.
      await current.field.fill(description,{timeout:4000});
      const checked=await waitFor(async()=>{
        await sameGroup(name,signal);
        const next=await editor(true);
        return next&&await matches(next.field,description)?next:null;
      },signal,4000);
      if(!checked)throw new DescriptionError("DESCRIPTION_INPUT");
      return {ready:true,control:checked.control};
    },
    checkDescription,
    async saveDescription(name,description,expectedControl,signal){
      const current=await checkDescription(name,description,expectedControl,signal);
      checkOrigin(signal);
      await current.save.click({timeout:4000});
    },
    async verifyDescription(name,description,signal){
      // Require the draft editor to close, then reopen the actual stored
      // editor and compare its value. A stale draft or timeout is not success.
      let absent=0;
      const closed=await waitFor(async()=>{
        await sameGroup(name,signal);
        absent=(await editorPanel())===null?absent+1:0;
        return absent>=2;
      },signal,10000);
      if(!closed)return false;
      await checkGroup(name,signal);
      const stored=await openEditor(name,signal,false,()=>{});
      if(!stored)return false;
      await sameGroup(name,signal);
      return matches(stored.field,description);
    }
  };
}

module.exports={DESCRIPTION,descriptionArgs,runDescriptionUpdate,createDescriptionControls,DescriptionError};
