const $=id=>document.getElementById(id);let toastTimer;
const eyeIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>';
const eyeOffIcon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 3 18 18"/><path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/><path d="M9.9 5.2A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a13.5 13.5 0 0 1-3 3.8"/><path d="M6.2 6.2C3.5 8.1 2 12 2 12s3.6 7 10 7a10 10 0 0 0 4.3-.9"/></svg>';
function setPasswordVisibility(inputId,buttonId,visible){
 const input=$(inputId),button=$(buttonId);
 if(!input||!button)return;
 input.type=visible?'text':'password';
 button.setAttribute('aria-label',visible?'Hide password':'Show password');
 button.setAttribute('title',visible?'Hide password':'Show password');
 button.setAttribute('aria-pressed',String(visible));
 button.innerHTML=visible?eyeOffIcon:eyeIcon;
}
function clearLoginPasswords(){
 $('customer-password').value='';
 $('owner-password').value='';
 setPasswordVisibility('customer-password','customer-password-toggle',false);
 setPasswordVisibility('owner-password','owner-password-toggle',false);
}
$('customer-password-toggle').addEventListener('click',()=>{
 setPasswordVisibility('customer-password','customer-password-toggle',$('customer-password').type==='password');
});
$('owner-password-toggle').addEventListener('click',()=>{
 setPasswordVisibility('owner-password','owner-password-toggle',$('owner-password').type==='password');
});
function toast(message){const el=$('toast');el.textContent=message;el.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),2600)}
async function apiFetch(input,options={}){
 const requestUrl=new URL(String(input),window.location.href);
 const method=String(options.method||'GET').toUpperCase();
 const headers=new Headers(options.headers||{});
 if(requestUrl.origin===window.location.origin&&!['GET','HEAD','OPTIONS'].includes(method)&&requestUrl.pathname!=='/webhook'){
  const tokenResponse=await fetch('/api/csrf-token',{headers:{Accept:'application/json'},credentials:'same-origin'});
  const tokenData=await tokenResponse.json().catch(()=>({}));
  if(!tokenResponse.ok||typeof tokenData.csrfToken!=='string')throw new Error('Could not establish a secure request token. Refresh and try again.');
  headers.set('X-CSRF-Token',tokenData.csrfToken);
 }
 return fetch(input,{...options,headers,credentials:options.credentials||'same-origin'});
}
async function loadHomeAnalytics(){try{const response=await apiFetch('/api/analytics',{headers:{Accept:'application/json'}});if(!response.ok)throw new Error();const data=await response.json();const a=data.analytics;$('home-total').textContent=Number(a.totalMessages).toLocaleString();$('home-replied').textContent=Number(a.totalReplies).toLocaleString();$('home-attention').textContent=Number(a.needsAttention).toLocaleString();$('home-new').textContent=Number(a.newMessages24h).toLocaleString();$('home-new-replied').textContent=Number(a.replies24h).toLocaleString();$('home-new-attention').textContent=Number(a.needsAttention24h).toLocaleString();}catch{for(const id of ['home-total','home-replied','home-attention','home-new','home-new-replied','home-new-attention'])$(id).textContent='—';}}
async function refreshStatus(){try{const response=await apiFetch('/api/status',{headers:{Accept:'application/json'}});if(!response.ok)throw new Error();const data=await response.json();if(data.connected){$('connection-state').textContent=data.username?'@'+data.username:'Connected to Meta';$('account-copy').textContent='Your Instagram account is connected. Automation remains paused until it is safely enabled.';$('connect').textContent='Reconnect with Meta';await loadHomeAnalytics();}else{$('connection-state').textContent='Not connected to Meta';$('account-copy').textContent='Connect your Instagram account to start setting up DM automation.';$('connect').textContent='Connect with Meta';for(const id of ['home-total','home-replied','home-attention','home-new','home-new-replied','home-new-attention'])$(id).textContent='—';}}catch{$('connection-state').textContent='Connection status unavailable';}}
$('connect').addEventListener('click',()=>{window.location.href='/auth/meta'});
$('preview-toggle').addEventListener('click',async()=>{
 const button=$('preview-toggle');button.disabled=true;
 try{
  const statusResponse=await apiFetch('/api/automation/status',{headers:{Accept:'application/json'}});
  const statusData=await statusResponse.json();if(!statusResponse.ok)throw new Error(statusData.error||'Could not check automation readiness.');
  if(statusData.readiness.automationEnabled){
   if(!window.confirm('Pause automatic Instagram replies?'))return;
   const response=await apiFetch('/api/automation/disable',{method:'POST',headers:{Accept:'application/json'}});
   const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not pause automation.');
   $('automation-state').textContent='Paused';button.textContent='Enable Automation';toast('Automation paused safely');return;
  }
  if(!statusData.readiness.canEnable){toast('Automation is still locked. Open Automation to see the remaining checks.');return;}
  if(!window.confirm('Enable automatic AI replies for your connected Instagram account? DM Pilot will reply to eligible incoming DMs within Instagram’s messaging window.'))return;
  const response=await apiFetch('/api/automation/enable',{method:'POST',headers:{Accept:'application/json'}});
  const data=await response.json();if(!response.ok)throw new Error(data.error||'Automation could not be enabled.');
  $('automation-state').textContent='Enabled';button.textContent='Pause Automation';toast('Automatic replies enabled');
 }catch(error){toast(error.message);}
 finally{button.disabled=false;}
});
async function loadInstructions(){ $('settings-state').textContent='Loading saved instructions…';try{const response=await apiFetch('/api/instructions',{headers:{Accept:'application/json'}});if(response.status===401){$('settings-state').textContent='Connect and select your Instagram account before saving instructions.';return;}if(!response.ok)throw new Error();const data=await response.json();$('reply-instructions').value=data.instructions||'';$('settings-state').textContent=data.updatedAt?'Saved instructions loaded.':'No instructions saved yet.';}catch{$('settings-state').textContent='Could not load settings. Please try again.';}}
$('test-ai').addEventListener('click',async()=>{
 const button=$('test-ai'),state=$('ai-test-state');
 button.disabled=true;button.textContent='Testing AI…';state.textContent='Sending a short dummy prompt to the configured AI provider. No Instagram message will be sent.';
 try{
  const response=await apiFetch('/api/ai/test',{method:'POST',headers:{'Accept':'application/json'}});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'AI connection test failed.');
  state.textContent='AI connection successful. Test response: '+data.reply;
  toast('AI connection verified');
 }catch(error){
  state.textContent=error.message==='Failed to fetch'?'Could not reach DM Pilot. Check your connection.':error.message;
 }finally{button.disabled=false;button.textContent='Test AI connection';}
});
$('save-instructions').addEventListener('click',async()=>{const button=$('save-instructions');button.disabled=true;button.textContent='Saving…';$('settings-state').textContent='';try{const response=await apiFetch('/api/instructions',{method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},body:JSON.stringify({instructions:$('reply-instructions').value})});const data=await response.json();if(!response.ok)throw new Error(data.error||'Save failed');$('settings-state').textContent='Instructions saved. Automation is still OFF.';toast('Reply instructions saved');}catch(error){$('settings-state').textContent=error.message==='Failed to fetch'?'Could not reach DM Pilot. Check your connection.':error.message;}finally{button.disabled=false;button.textContent='Save instructions';}});
let inboxCursor=null;let inboxLoading=false;
async function loadInbox(append=false){
 if(inboxLoading)return;inboxLoading=true;
 const list=$('message-list'),more=$('load-older-inbox');
 if(!append){inboxCursor=null;list.innerHTML='<div class="message-empty">Loading recent messages…</div>';}
 $('inbox-note').textContent='';more.hidden=true;more.disabled=true;more.textContent='Loading…';
 try{
  const params=new URLSearchParams({limit:'50'});if(append&&inboxCursor)params.set('before',inboxCursor);
  const response=await apiFetch('/api/inbox?'+params.toString(),{headers:{Accept:'application/json'}});
  if(response.status===401){list.innerHTML='<div class="message-empty">Connect and select your Instagram account to view its inbox.</div>';return;}
  const data=await response.json();if(!response.ok)throw new Error(data.error||'Inbox unavailable');
  if(!append)list.innerHTML='';
  if(!data.messages.length&&!append){list.innerHTML='<div class="message-empty">No incoming messages have been recorded yet.</div>';return;}
  for(const message of data.messages){
   const item=document.createElement('article');item.className='message-item';
   const meta=document.createElement('div');meta.className='message-meta';
   const sender=document.createElement('span');sender.textContent='Sender · '+message.senderId;
   const status=document.createElement('span');status.className='message-status';
   status.textContent=message.responseSent?'AI reply sent':message.status==='failed'?'Needs attention':message.status==='pending'?'Waiting':'Received';
   meta.append(sender,status);
   const body=document.createElement('div');body.className='message-text';body.textContent=message.text;
   const time=document.createElement('div');time.className='message-meta message-time';time.textContent=new Date(message.receivedAt).toLocaleString();
   item.append(meta,body,time);
   if(!message.responseSent&&['pending','processed'].includes(message.status)){
    const testReply=document.createElement('button');testReply.type='button';testReply.className='secondary test-reply';testReply.textContent='Send one AI test reply';
    testReply.addEventListener('click',async()=>{
     if(!window.confirm('This sends one real AI-generated Instagram reply to the sender of this DM. Continue?'))return;
     testReply.disabled=true;testReply.textContent='Sending one reply…';$('inbox-note').textContent='';
     try{
      const response=await apiFetch('/api/inbox/'+encodeURIComponent(message.id)+'/test-reply',{method:'POST',headers:{Accept:'application/json'}});
      const result=await response.json();if(!response.ok)throw new Error(result.error||'One-time reply failed.');
      toast('One AI reply sent successfully');$('inbox-note').textContent='Confirmed reply: '+result.reply;await loadInbox(false);await loadHomeAnalytics();
     }catch(error){$('inbox-note').textContent=error.message;testReply.disabled=false;testReply.textContent='Send one AI test reply';}
    });
    item.append(testReply);
   }
   list.append(item);
  }
  inboxCursor=data.nextCursor||null;more.hidden=!data.hasMore;more.disabled=false;more.textContent='Load older messages';
  if(append&&!data.messages.length)$('inbox-note').textContent='You have reached the beginning of this inbox.';
 }catch(error){
  if(!append){list.innerHTML='<div class="message-empty"></div>';list.firstChild.textContent=error.message==='Failed to fetch'?'Could not reach DM Pilot. Check your connection.':error.message;}
  else{$('inbox-note').textContent=error.message==='Failed to fetch'?'Could not reach DM Pilot. Check your connection.':error.message;more.hidden=false;more.disabled=false;more.textContent='Retry loading older messages';}
 }finally{inboxLoading=false;}
}
$('refresh-inbox').addEventListener('click',()=>loadInbox(false));
$('load-older-inbox').addEventListener('click',()=>loadInbox(true));
async function loadAnalytics(){ $('analytics-note').textContent='Loading account analytics…';try{const response=await apiFetch('/api/analytics',{headers:{Accept:'application/json'}});if(response.status===401){$('analytics-note').textContent='Connect and select your Instagram account to view real analytics.';return;}const data=await response.json();if(!response.ok)throw new Error(data.error||'Analytics unavailable');const a=data.analytics;const values={total:a.totalMessages,replies:a.totalReplies,new:a.newMessages24h,repliesDay:a.replies24h,attention:a.needsAttention,attentionDay:a.needsAttention24h};for(const [key,value] of Object.entries(values))$('metric-'+key).textContent=Number(value).toLocaleString();$('analytics-note').textContent=a.totalMessages===0?'No incoming messages have been recorded yet. Your analytics will appear here after messages arrive.':'Only messages recorded by DM Pilot are included. Confirmed AI replies count only after a successful send.';$('analytics-updated').textContent='Live account data · Last 24 hours and lifetime totals';}catch(error){$('analytics-note').textContent=error.message==='Failed to fetch'?'Could not reach DM Pilot. Check your connection.':error.message;}}
$('refresh-analytics').addEventListener('click',loadAnalytics);
document.querySelectorAll('.nav').forEach(button=>button.addEventListener('click',()=>{document.querySelectorAll('.nav').forEach(item=>item.classList.remove('active'));button.classList.add('active');const tab=button.dataset.tab;$('home-view').classList.toggle('hidden',tab!=='Home');$('inbox-view').classList.toggle('open',tab==='Inbox');$('settings-view').classList.toggle('open',tab==='Settings');$('analytics-view').classList.toggle('open',tab==='Analytics');$('automation-view').classList.toggle('open',tab==='Automation');if(tab==='Inbox')loadInbox();else if(tab==='Settings')loadInstructions();else if(tab==='Analytics')loadAnalytics();else if(tab==='Automation')loadAutomationReadiness();}));
async function loadAutomationReadiness(){const list=$('automation-checks');list.innerHTML='<div class="message-empty">Checking account safety requirements…</div>';try{const response=await apiFetch('/api/automation/status',{headers:{Accept:'application/json'}});if(response.status===401){$('automation-page-state').textContent='Not connected';$('automation-summary').textContent='Connect and select an Instagram account to check its readiness.';list.innerHTML='<div class="message-empty">No account is selected.</div>';return;}const data=await response.json();if(!response.ok)throw new Error(data.error||'Readiness check unavailable');const r=data.readiness;$('automation-page-state').textContent=r.automationEnabled?'Enabled':r.canEnable?'Ready':'Locked';$('automation-summary').textContent=r.summary;$('automation-state').textContent=r.automationEnabled?'Enabled':'Paused';$('preview-toggle').textContent=r.automationEnabled?'Pause Automation':'Enable Automation';list.innerHTML='';for(const check of r.checks){const row=document.createElement('div');row.className='readiness-row';const mark=document.createElement('div');mark.className='readiness-mark'+(check.ready?' ready':'');mark.textContent=check.ready?'✓':'•';const copy=document.createElement('div');copy.className='readiness-copy';const title=document.createElement('strong');title.textContent=check.label;const detail=document.createElement('span');detail.textContent=check.detail;copy.append(title,detail);row.append(mark,copy);list.append(row);}}catch(error){$('automation-page-state').textContent='Unavailable';$('automation-summary').textContent=error.message;list.innerHTML='';}}
const authChangeKey='dmPilotAuthChanged';
function broadcastAuthChange(){
 try{localStorage.setItem(authChangeKey,String(Date.now()));}catch{}
}
window.addEventListener('storage',event=>{
 if(event.key===authChangeKey)window.location.reload();
});
let authMode='login';
let ownerLoginEnabled=false;
let pendingPasswordResetToken=null;
function setAuthMode(mode){
 clearLoginPasswords();
 if(mode!=='reset')pendingPasswordResetToken=null;
 authMode=mode;
 const owner=mode==='owner',register=mode==='register',reset=mode==='reset';
 $('customer-fields').classList.toggle('hidden',owner);
 $('legacy-owner-field').classList.toggle('hidden',!owner||reset);
 $('customer-email-label').classList.toggle('hidden',reset);
 $('customer-email').classList.toggle('hidden',reset);
 $('customer-password-label').textContent=reset?'New password':'Password';
 $('customer-password').setAttribute('autocomplete',reset?'new-password':'current-password');
 $('workspace-name-label').classList.toggle('hidden',!register);
 $('customer-workspace').classList.toggle('hidden',!register);
 $('customer-email').required=!owner&&!reset;
 $('customer-password').required=!owner;
 $('owner-password').required=owner;
 $('owner-login-title').textContent=owner?'Owner login':register?'Create your DM Pilot account':reset?'Choose a new password':'Welcome to DM Pilot';
 $('owner-login-description').textContent=owner?'Use the existing private installation owner password.':register?'Create your own private workspace. Your Instagram accounts and messages will be isolated from other customers.':reset?'Enter a new password for your DM Pilot account.':'Sign in to your private workspace. Your Instagram accounts and messages stay separate from other customers.';
 $('customer-login-submit').textContent=owner?'Unlock dashboard':register?'Create account':reset?'Set new password':'Sign in';
 $('customer-mode-switch').textContent=register?'Already have an account? Sign in':reset?'Back to sign in':'Create a customer account';
 $('customer-mode-switch').classList.toggle('hidden',owner);
 $('forgot-password').classList.toggle('hidden',owner||register||reset);
 $('resend-verification').classList.toggle('hidden',owner||register||reset);
 $('legacy-owner-switch').classList.toggle('hidden',reset||!ownerLoginEnabled);
 $('legacy-owner-switch').textContent=owner?'Back to customer login':'Existing installation owner? Use owner login';
 $('owner-login-error').textContent='';
}
$('customer-mode-switch').addEventListener('click',()=>setAuthMode(authMode==='register'||authMode==='reset'?'login':'register'));
$('legacy-owner-switch').addEventListener('click',()=>setAuthMode(authMode==='owner'?'login':'owner'));
$('customer-login-form').addEventListener('submit',async event=>{
 event.preventDefault();
 const button=$('customer-login-submit'),error=$('owner-login-error');
 button.disabled=true;error.textContent='';
 const email=$('customer-email').value.trim(),password=$('customer-password').value;
 try{
  if(authMode==='owner'){
   const response=await apiFetch('/api/owner/login',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},credentials:'same-origin',body:JSON.stringify({password:$('owner-password').value})});
   const data=await response.json();if(!response.ok)throw new Error(data.error||'Owner login failed.');
   clearLoginPasswords();broadcastAuthChange();window.location.reload();return;
  }
  if(authMode==='register'){
   const response=await apiFetch('/api/customer/register',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({email,password,workspaceName:$('customer-workspace').value})});
   const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not create account.');
   error.textContent=data.message||'Check your email for a verification link.';
   clearLoginPasswords();return;
  }
  if(authMode==='reset'){
   if(!pendingPasswordResetToken)throw new Error('This password reset link is missing or expired. Request a new one.');
   const response=await apiFetch('/api/customer/password-reset/complete',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({token:pendingPasswordResetToken,password})});
   const data=await response.json();if(!response.ok)throw new Error(data.error||'Could not reset your password.');
   pendingPasswordResetToken=null;
   setAuthMode('login');
   error.textContent=data.message||'Password updated. Sign in with your new password.';
   return;
  }
  const response=await apiFetch('/api/customer/login',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({email,password})});
  const data=await response.json();if(!response.ok)throw new Error(data.error||'Sign in failed.');
  clearLoginPasswords();broadcastAuthChange();window.location.reload();
 }catch(err){error.textContent=err.message==='Failed to fetch'?'Could not reach DM Pilot. Check your connection.':err.message;}
 finally{button.disabled=false;button.textContent=authMode==='owner'?'Unlock dashboard':authMode==='register'?'Create account':authMode==='reset'?'Set new password':'Sign in';}
});
$('resend-verification').addEventListener('click',async()=>{
 const email=$('customer-email').value.trim();
 if(!email){$('owner-login-error').textContent='Enter your email address first.';return;}
 try{
  const response=await apiFetch('/api/customer/verification/resend',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({email})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'Could not resend verification email.');
  clearLoginPasswords();
  $('owner-login-error').textContent=data.message||'If the account is awaiting verification, a new link will be sent.';
 }catch(error){
  $('owner-login-error').textContent=error.message==='Failed to fetch'?'Could not reach DM Pilot. Please try again.':error.message;
 }
});
$('forgot-password').addEventListener('click',async()=>{
 const email=$('customer-email').value.trim();
 if(!email){$('owner-login-error').textContent='Enter your email address first.';return;}
 try{
  const response=await apiFetch('/api/customer/password-reset/request',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({email})});
  const data=await response.json();clearLoginPasswords();$('owner-login-error').textContent=data.message||'If the account exists, a reset link will be sent.';
 }catch{$('owner-login-error').textContent='Could not request a reset link. Please try again.';}
});
async function processAccountLink(){
 const params=new URLSearchParams(location.hash.replace(/^#/,''));
 const verifyToken=params.get('verify');
 const resetToken=params.get('reset');
 if(verifyToken){
  setAuthMode('login');
  try{
   const response=await apiFetch('/api/customer/verify-email',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({token:verifyToken})});
   const data=await response.json();$('owner-login-error').textContent=data.message||data.error||'Email verification complete.';
  }catch{$('owner-login-error').textContent='Could not verify email. Please try the link again.';}
  history.replaceState(null,'',location.pathname);
 }
 if(resetToken){
  pendingPasswordResetToken=resetToken;
  setAuthMode('reset');
  $('owner-login-error').textContent='Choose a new password with at least 12 characters.';
  history.replaceState(null,'',location.pathname);
 }
}
async function initializeOwnerAccess(){
 const login=$('owner-login'),shell=document.querySelector('.shell'),nav=document.querySelector('.bottom'),logout=$('owner-logout');
 // A one-time reset link takes precedence over an existing customer session.
 // Password reset revokes that session version, so keep the reset form visible.
 if(pendingPasswordResetToken){
  login.classList.remove('hidden');
  shell.classList.add('hidden');
  nav.classList.add('hidden');
  return;
 }
 if(location.protocol==='file:'){login.classList.add('hidden');shell.classList.remove('hidden');nav.classList.remove('hidden');return;}
 try{
  const customerResponse=await apiFetch('/api/customer/status',{headers:{Accept:'application/json'},credentials:'same-origin'});
  const customerState=customerResponse.ok?await customerResponse.json():{authenticated:false};
  if(customerState.authenticated){
   $('claim-legacy-workspace').classList.add('hidden');
   login.classList.add('hidden');shell.classList.remove('hidden');nav.classList.remove('hidden');logout.classList.remove('hidden');
   refreshStatus();return;
  }
  const ownerResponse=await apiFetch('/api/owner/status',{headers:{Accept:'application/json'},credentials:'same-origin'});
  const ownerState=ownerResponse.ok?await ownerResponse.json():{required:false,authenticated:false};
  ownerLoginEnabled=ownerState.required===true;
  if(ownerState.required&&ownerState.authenticated){
   $('claim-legacy-workspace').classList.remove('hidden');
   login.classList.add('hidden');shell.classList.remove('hidden');nav.classList.remove('hidden');logout.classList.remove('hidden');
   refreshStatus();return;
  }
  shell.classList.add('hidden');nav.classList.add('hidden');login.classList.remove('hidden');setAuthMode('login');
 }catch(error){
  shell.classList.add('hidden');nav.classList.add('hidden');login.classList.remove('hidden');
  $('owner-login-title').textContent='Access check unavailable';
  $('owner-login-error').textContent='Could not verify your login. Refresh and try again.';
  $('customer-login-submit').disabled=true;
 }
}
$('claim-legacy-workspace').addEventListener('click',async()=>{
 const email=window.prompt('Email address for your personal DM Pilot login:');
 if(!email)return;
 const password=window.prompt('Create a password with at least 12 characters:');
 if(!password)return;
 try{
  const response=await apiFetch('/api/customer/claim-legacy',{method:'POST',headers:{'Content-Type':'application/json',Accept:'application/json'},body:JSON.stringify({email,password})});
  const data=await response.json();
  if(!response.ok)throw new Error(data.error||'Could not set up personal login.');
  window.alert(data.message||'Check your email to verify the personal login.');
 }catch(error){window.alert(error.message==='Failed to fetch'?'Could not reach DM Pilot. Please try again.':error.message);}
});
$('owner-logout').addEventListener('click',async()=>{
 try{
  const response=await apiFetch('/api/customer/logout',{method:'POST',headers:{Accept:'application/json'},credentials:'same-origin'});
  if(!response.ok)throw new Error();
  broadcastAuthChange();window.location.reload();
 }catch{$('owner-login-error').textContent='Could not log out. Please retry.';}
});
processAccountLink().finally(initializeOwnerAccess);
