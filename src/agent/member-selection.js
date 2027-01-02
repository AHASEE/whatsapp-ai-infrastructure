"use strict";

// Browser-only comparisons; only booleans and element handles cross the
// browser boundary. Never enumerate or return contacts to the model.
const SEARCH='input[type="text"],input[type="search"],textarea,[contenteditable="true"],[role="searchbox"]';
const ROW='button,[role="button"],[role="option"],[role="checkbox"],[role="row"],[role="listitem"]';
const EMPTY_OR_COUNT=/^\d{1,6}\s+(?:(?:members?|participants?|contacts?)\s+)?selected$/i;
const SELECTED_REGION='[aria-label="Selected members" i],[aria-label="Selected participants" i],[aria-label="Selected contacts" i]';
const SELECTED_CONTROL='[aria-label^="Remove selected " i],[role="checkbox"][aria-checked="true"],[role="option"][aria-selected="true"]';
const visible=loc=>loc.filter({visible:true});
async function selectableRow(rows,pinned=null){
  return rows.evaluate((el,previous)=>{
    if(previous&&el!==previous)return false;
    if(!el.isConnected||el.closest('[aria-disabled="true"],[disabled],[aria-checked="true"],[aria-selected="true"]'))return false;
    // An exact text match must never turn a navigation or submission control
    // into a contact result, even if an account uses that display name.
    const action=/^(?:add(?: (?:group )?(?:members?|participants?|contacts?))?|next|done|create|save|confirm|ok|cancel|close|back|search|remove|group info|invite(?: to group via link)?)$/i;
    if([el.getAttribute?.("aria-label"),el.getAttribute?.("title"),el.innerText].some(s=>action.test(String(s??"").trim())))return false;
    if(el.querySelector?.('svg title')?.textContent?.trim()==="ic-check")return false;
    return true;
  },pinned,{timeout:1000});
}

async function tokenMatchesTarget(token,target){
  return token.evaluate((el,name)=>{
    const norm=s=>typeof s==="string"?s.replace(/[\u200b\u200e\u200f]/g,"").trim():"";
    const exact=s=>norm(s)===name;
    const label=norm(el.getAttribute("aria-label"));
    if(label.toLowerCase().startsWith("remove selected "))return exact(label.slice(16));
    if(label.toLowerCase().startsWith("remove "))return exact(label.slice(7));
    if(exact(label)||exact(el.getAttribute("title"))||exact(el.innerText))return true;
    // A generic Remove icon can have its own chip label as a sibling.
    // Never search the entire selection region or contact list.
    if(label.toLowerCase()==="remove"&&el.parentElement&&!el.parentElement.matches('[aria-label="Selected members" i],[aria-label="Selected participants" i],[aria-label="Selected contacts" i]')){
      return exact(el.parentElement.getAttribute("title"))||
        [...el.parentElement.children].some(child=>child!==el&&(exact(child.getAttribute("title"))||exact(child.innerText)));
    }
    return false;
  },target,{timeout:1000});
}
async function searchState(search,target){
  return search.evaluate((el,name)=>{
    const value=String(el.value??el.innerText??"").replace(/[\u200b\u200e\u200f]/g,"").trim();
    return !value?"empty":value===name?"exact":"different";
  },target,{timeout:1000});
}
async function hasSelection(panel){
  if(await panel.locator(SELECTED_CONTROL).count())return true;
  if(await panel.locator(SELECTED_REGION).locator('button[aria-label^="Remove" i],[role="button"][aria-label^="Remove" i]').count())return true;
  const count=visible(panel.getByText(EMPTY_OR_COUNT));
  if(!await count.count())return false;
  if(await count.count()!==1)return true;
  return count.evaluate(el=>!/^0\s+/.test(el.innerText.trim()),undefined,{timeout:1000});
}
function matchingRows(panel,target){
  // Exclude search input, selection chips and their descendants. Restrict to
  // actual interactive/semantic rows inside the already verified picker.
  const text=visible(panel.getByText(target,{exact:true}).and(panel.locator('xpath=.//*[not(ancestor-or-self::*[self::input or self::textarea or @contenteditable="true" or @role="searchbox" or @aria-label="Selected members" or @aria-label="Selected participants" or @aria-label="Selected contacts"])]')));
  return visible(text.locator('xpath=ancestor-or-self::*[self::button or @role="button" or @role="option" or @role="checkbox" or @role="row" or @role="listitem"][1]').and(panel.locator(ROW)));
}
async function selectExactMember({picker,preparedPicker,sameGroup,checkOrigin,oneVisible,waitFor,signal,groupName,target}){
  // Every check is bound to the target group and verified picker. No manual
  // selection fallback in automatic mode, and never click a replacement row.
  const scoped=async()=>{
    await sameGroup(groupName,signal);
    checkOrigin(signal);
    const panel=await picker();
    if(!panel)return null;
    const search=visible(panel.locator(SEARCH));
    if(!await oneVisible(search)||!await search.isEditable({timeout:1000}))return null;
    return {panel,search};
  };
  const start=await waitFor(scoped,signal,10000);
  if(!start||await hasSelection(start.panel))return null;
  const initial=await searchState(start.search,target);
  if(initial==="different")return null;
  if(initial==="empty"){
    const handle=await start.search.elementHandle({timeout:1000});
    try{
      const current=await scoped();
      if(!current||await hasSelection(current.panel)||
        !await current.search.evaluate((el,old)=>el===old&&el.isConnected,handle,{timeout:1000})||
        await searchState(current.search,target)!=="empty")return null;
      checkOrigin(signal);
      await handle.fill(target,{timeout:4000});
    }finally{await handle.dispose().catch(()=>{});}
  }
  let pinned=null;
  try{
    const stable=await waitFor(async()=>{
      const current=await scoped();
      if(!current)return null;
      if(await hasSelection(current.panel)||await searchState(current.search,target)!=="exact")throw Error("Picker changed.");
      const rows=matchingRows(current.panel,target);
      const count=await rows.count();
      if(count>1)throw Error("Ambiguous contact.");
      if(count!==1||!await oneVisible(rows)||!await rows.isEnabled({timeout:1000})){
        if(pinned){await pinned.dispose().catch(()=>{});pinned=null;}
        return null;
      }
      const selectable=await selectableRow(rows);
      if(!selectable)throw Error("Contact not selectable.");
      if(pinned){
        if(await rows.evaluate((el,old)=>el===old&&el.isConnected,pinned,{timeout:1000}))return true;
        await pinned.dispose().catch(()=>{});
      }
      pinned=await rows.elementHandle({timeout:1000});
      return null;
    },signal,10000);
    if(!stable||!pinned)return null;
    const current=await scoped();
    if(!current||await hasSelection(current.panel)||await searchState(current.search,target)!=="exact")return null;
    const rows=matchingRows(current.panel,target);
    if(!await oneVisible(rows)||!await rows.isEnabled({timeout:1000})||
      !await selectableRow(rows,pinned))return null;
    checkOrigin(signal);
    // This selects a draft chip only. It does not submit group membership.
    await pinned.click({timeout:4000});
  }finally{if(pinned)await pinned.dispose().catch(()=>{});}
  return waitFor(async()=>{
    await sameGroup(groupName,signal);
    checkOrigin(signal);
    const ready=await preparedPicker();
    return ready&&await tokenMatchesTarget(ready.token,target)?ready:null;
  },signal,12000);
}
module.exports={selectExactMember,tokenMatchesTarget};
