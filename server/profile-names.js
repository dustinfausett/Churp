import {ageAt} from '../shared/family.js';

function field(value,label){
  if(typeof value!=='string'||value.trim().length>80){
    throw Object.assign(new Error(`Enter a valid ${label.toLowerCase()} of at most 80 characters.`),{status:400});
  }
  return value.trim()||null;
}

export function accountDisplayName(user){
  if(user.deleted_at||!user.first_name)return user.display_name||user.name;
  const age=ageAt(user.birth_date);
  return user.display_name||[user.first_name,age!==null&&age>=18?user.last_name:null].filter(Boolean).join(' ');
}

export function profileNames(user,body,{registration=false,requireFullName=false}={}){
  const modern=['first_name','last_name','display_name'].some(key=>Object.hasOwn(body,key));
  const next={...user};
  if(modern){
    for(const [key,label] of [['first_name','First name'],['last_name','Last name'],['display_name','Display name']]){
      if(Object.hasOwn(body,key))next[key]=field(body[key],label);
    }
    if(!next.first_name&&(registration||requireFullName||user.first_name))throw Object.assign(new Error('Enter a first name.'),{status:400});
    if(!next.last_name&&(registration||requireFullName||user.last_name))throw Object.assign(new Error('Enter a last name.'),{status:400});
  }else if(Object.hasOwn(body,'name')||registration){
    next.display_name=field(body.name,'Display name');
    if(!next.display_name)throw Object.assign(new Error('Enter a display name.'),{status:400});
  }
  return {first_name:next.first_name??null,last_name:next.last_name??null,
    display_name:next.display_name??null,name:accountDisplayName(next)};
}

export const validateTreeName=value=>field(value,'Tree display name');

// The supplied aliases and expressions are static SQL written by callers.
export const treeDisplayName=(user,tree)=>`COALESCE((SELECT n.display_name FROM tree_display_names n
  WHERE n.community_id=${tree} AND n.user_id=${user}.id),${user}.name)`;
