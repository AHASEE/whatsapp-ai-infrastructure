"use strict";
const {taskContainsName}=require("./memory");

// Only an explicitly supplied display name, not a phone, CSV, or contact list.
function validateLocalMember(value){
  if(value===null||value===undefined)return null;
  if(typeof value!=="object"||Array.isArray(value)||Object.keys(value).length!==2||
    !Object.hasOwn(value,"displayName")||value.consentConfirmed!==true||
    typeof value.displayName!=="string")throw Error("Enter one exact saved contact name and confirm consent.");
  const displayName=value.displayName.trim();
  if(!displayName||displayName.length>80||/^(?:add(?: (?:group )?(?:members?|participants?|contacts?))?|next|done|create|save|confirm|ok|cancel|close|back|search|remove|group info|invite(?: to group via link)?)$/i.test(displayName)||/[\p{C}\r\n,;@]|https?:|www\./iu.test(displayName)||
    !/\p{L}/u.test(displayName)||(displayName.match(/\d/g)||[]).length>=7)
    throw Error("Use one saved contact display name, not phone numbers or lists.");
  return {displayName,consentConfirmed:true};
}
function checkLocalMember(value,enabled,task){
  const member=validateLocalMember(value);
  if(member&&!enabled)throw Error("Local automatic member selection is disabled.");
  if(member&&taskContainsName(task,member.displayName))throw Error("Keep the contact name only in the local input, not the task prompt.");
  return member;
}
module.exports={validateLocalMember,checkLocalMember};
