'use strict';
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert');
const {createGasMock}=require('./mock_gas');
const ROOT=path.join(__dirname,'..');
const FILES=['config_schema.js','config_app.js','config_seed.js','utils_schema.js','utils_core.js','validators_auth.js','validators_tx.js','repo_base.js','svc_config.js','svc_auth.js','svc_account.js','svc_master.js','svc_transaction.js','ctrl_base.js','ctrl_data.js','ctrl_web.js','admin_tools.js','setup_database.js'];
function env(){
  const gas=createGasMock(),ctx=vm.createContext(Object.assign({__off:0},gas.globals));
  FILES.forEach(f=>vm.runInContext(fs.readFileSync(path.join(ROOT,f),'utf8'),ctx,{filename:f}));
  const run=c=>vm.runInContext(c,ctx), call=(fn,...a)=>JSON.parse(run('(function(){return JSON.stringify('+fn+'('+a.map(x=>JSON.stringify(x)).join(',')+'))})()'));
  const api=(ep,t,p)=>JSON.parse(run('JSON.stringify(apiCall('+JSON.stringify(ep)+','+JSON.stringify(t||null)+','+JSON.stringify(p||{})+'))'));
  run('nowDate_=function(){return new Date(Date.now()+__off)}');
  return {gas,run,call,api};
}
const e=env(); assert.strictEqual(e.call('setupDatabase').ok,true);
const ss=e.gas.spreadsheets[e.gas.props.DB_SPREADSHEET_ID],cfg=ss.getSheetByName('CONFIG'),users=ss.getSheetByName('USERS');
for(let r=2;r<=cfg.getLastRow();r++)if(cfg.getRange(r,1).getValue()==='auth_pbkdf2_iterations')cfg.getRange(r,2).setValue(1000);
function raw(sh,r,c,v){sh.getRange(r,c).setValue(v)}
raw(users,2,2,'arif@example.com');raw(users,2,4,'OWNER');raw(users,2,5,true);
raw(users,3,2,'nia@example.com');raw(users,3,4,'MEMBER');raw(users,3,5,true);
raw(users,4,1,'USR-003');raw(users,4,2,'budi@example.com');raw(users,4,3,'Budi');raw(users,4,4,'VIEWER');raw(users,4,5,true);
e.call('adminIssueSetupCodes');
const codes={};e.gas.logs.filter(x=>/Kode setup/.test(x)).pop().split('\n').forEach(x=>{const m=x.match(/(USR-\d+) \| (\S+) \| ([A-Z2-9-]{14})/);if(m)codes[m[2]]=m[3]});
function login(email){const a=e.api('auth.login',null,{email,password:codes[email]});assert(a.ok,JSON.stringify(a));const b=e.api('auth.changePassword',a.data.token,{current_password:codes[email],new_password:'Arnia-Test-77'});assert(b.ok,JSON.stringify(b));return b.data.token}
const OWN=login('arif@example.com'),MEM=login('nia@example.com'),VIEW=login('budi@example.com');
const D=n=>e.run('addDaysIso_(isoDate_(nowDate_()),'+n+')'),TODAY=D(0);
const ok=r=>{assert.strictEqual(r.ok,true,JSON.stringify(r));return r.data},bad=(r,c)=>assert.strictEqual(r.error.code,c,JSON.stringify(r));
console.log('\n== Arnia Finance Phase 4 regression ==');
bad(e.api('accounts.create',MEM,{}),'FORBIDDEN');bad(e.api('transactions.create',VIEW,{}),'FORBIDDEN');
const acc=ok(e.api('accounts.create',OWN,{account_name:'BCA',account_type:'BANK',institution:'Bank BCA',opening_balance:1000000,opening_balance_date:D(-10),is_liquid:true}));
assert.strictEqual(acc.balance,1000000);assert.strictEqual(acc.account_id,'ACC-001');
const cat=ok(e.api('categories.create',OWN,{category_name:'Gaji',category_type:'INCOME'}));assert.strictEqual(cat.status,'CONFIRMED');
const base={transaction_date:TODAY,transaction_type:'EXPENSE',account_id:acc.account_id,category_id:'CAT-004',subcategory_id:'SUB-004',amount:100000,description:'Bensin Pertamax',payment_method:'CASH',idempotency_key:'arnia-test-001'};
const t1=ok(e.api('transactions.create',MEM,base));assert.strictEqual(t1.transaction.amount,100000);
const m1=ok(e.api('master.list',MEM));assert.strictEqual(m1.accounts[0].balance,900000);
const dup=e.api('transactions.create',MEM,Object.assign({},base,{idempotency_key:'arnia-test-002'}));assert.strictEqual(dup.error.code,'DUPLICATE_WARNING');
const t2=ok(e.api('transactions.create',MEM,Object.assign({},base,{idempotency_key:'arnia-test-002',confirm_duplicate:true})));assert.notStrictEqual(t1.transaction.transaction_id,t2.transaction.transaction_id);
ok(e.api('transactions.void',MEM,{transaction_id:t2.transaction.transaction_id,reason:'Koreksi'}));
assert.strictEqual(ok(e.api('master.list',VIEW)).accounts[0].balance,900000);
const x='<img src=x onerror="window.__pwned=1">';const xt=ok(e.api('transactions.create',MEM,Object.assign({},base,{idempotency_key:'arnia-xss-1',description:x,amount:5000})));assert.strictEqual(xt.transaction.description,x);
const sum=ok(e.api('transactions.summary',VIEW,{date_from:TODAY,date_to:TODAY}));assert.strictEqual(sum.expense_total,105000);
assert.strictEqual(ok(e.api('transactions.create',MEM,Object.assign({},base,{idempotency_key:'arnia-test-001'}))).idempotent_replay,true);
console.log('PASS: role, rekening, kategori, saldo, duplikat, VOID, XSS text, summary, idempotensi');
console.log('Phase 4 regression lulus.');
