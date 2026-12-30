/**
 * validators_tx.js | Phase 4
 * Aturan bisnis transaksi. Fungsi murni; validasi server adalah sumber kebenaran.
 */
const MAX_AMOUNT_ = 1000000000000;
const TX_CREATE_KEYS_ = ['transaction_date','transaction_type','account_id','to_account_id','category_id','subcategory_id','amount','description','beneficiary_id','payment_method','reference_id','idempotency_key','confirm_duplicate'];
const TX_UPDATE_KEYS_ = ['transaction_date','transaction_type','account_id','to_account_id','category_id','subcategory_id','amount','description','beneficiary_id','payment_method','reference_id','confirm_duplicate'];

function parseIsoDate_(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const y=Number(s.slice(0,4)), m=Number(s.slice(5,7)), d=Number(s.slice(8,10));
  if (y<2000 || y>2100) return null;
  const dt=new Date(y,m-1,d);
  return dt.getFullYear()===y && dt.getMonth()===m-1 && dt.getDate()===d ? dt : null;
}
function addDaysIso_(iso,n){const d=parseIsoDate_(iso); if(!d) return null; d.setDate(d.getDate()+n); return isoDate_(d);}
function trimOrNull_(v){if(v===null||v===undefined)return null; if(typeof v!=='string')return v; const t=v.trim(); return t===''?null:t;}
function pickInput_(input,allowedKeys){
  const errors=[],values={};
  if(!input||typeof input!=='object'||Array.isArray(input))return{values,errors:['Payload harus berupa objek.']};
  Object.keys(input).forEach(k=>{if(allowedKeys.indexOf(k)<0)errors.push('Kolom tidak diizinkan: '+k);else values[k]=trimOrNull_(input[k]);});
  return{values,errors};
}
function validateTransaction_(t,refs,opts){
  const errs=[],has=v=>v!==null&&v!==undefined&&v!=='',active=r=>truthy_(r.is_active);
  const d=parseIsoDate_(t.transaction_date);
  if(!d)errs.push('transaction_date: tanggal tidak valid (format YYYY-MM-DD).');
  else if(!opts.skipFuture&&t.transaction_date>addDaysIso_(opts.today,opts.maxFutureDays))errs.push('transaction_date: tanggal terlalu jauh di masa depan (maksimal '+opts.maxFutureDays+' hari dari hari ini).');
  if(ENUMS.TRANSACTION_TYPE.indexOf(t.transaction_type)<0)errs.push('transaction_type: harus INCOME, EXPENSE, atau TRANSFER.');
  if(typeof t.amount!=='number'||!isFinite(t.amount)||Math.floor(t.amount)!==t.amount)errs.push('amount: harus bilangan bulat (Rupiah).');
  else if(t.amount<=0)errs.push('amount: harus lebih dari 0.');
  else if(t.amount>MAX_AMOUNT_)errs.push('amount: melebihi batas wajar.');
  if(typeof t.description!=='string'||!t.description.trim())errs.push('description: wajib diisi.');
  else if(t.description.length>200)errs.push('description: maksimal 200 karakter.');
  else if(/[\u0000-\u001f\u007f]/.test(t.description))errs.push('description: tidak boleh memuat karakter kontrol atau baris baru.');
  if(ENUMS.PAYMENT_METHOD.indexOf(t.payment_method)<0)errs.push('payment_method: pilih metode pembayaran yang valid.');
  if(has(t.reference_id)&&(typeof t.reference_id!=='string'||t.reference_id.length>64||/[\u0000-\u007f]/.test(t.reference_id)))errs.push('reference_id: maksimal 64 karakter.');
  if(has(t.idempotency_key)&&!/^[A-Za-z0-9_-]{8,64}$/.test(String(t.idempotency_key)))errs.push('idempotency_key: format tidak valid.');
  const acc=has(t.account_id)?refs.accounts[t.account_id]:null,toAcc=has(t.to_account_id)?refs.accounts[t.to_account_id]:null;
  const checkAccount=(a,label,id)=>{
    if(!has(id)){errs.push(label+': wajib diisi.');return;}
    if(!a){errs.push(label+': rekening tidak ditemukan.');return;}
    if(!active(a))errs.push(label+': rekening nonaktif.');
    if(d&&isDateObject_(a.opening_balance_date)&&t.transaction_date<isoDate_(a.opening_balance_date))errs.push(label+': tanggal transaksi sebelum tanggal saldo awal rekening ('+isoDate_(a.opening_balance_date)+').');
  };
  checkAccount(acc,'account_id',t.account_id);
  if(t.transaction_type==='TRANSFER'){
    checkAccount(toAcc,'to_account_id',t.to_account_id);
    if(has(t.account_id)&&t.account_id===t.to_account_id)errs.push('to_account_id: rekening tujuan harus berbeda dari rekening sumber.');
    if(has(t.category_id)||has(t.subcategory_id))errs.push('category_id: transfer tidak memakai kategori.');
  }else if(t.transaction_type==='INCOME'||t.transaction_type==='EXPENSE'){
    if(has(t.to_account_id))errs.push('to_account_id: hanya untuk transfer.');
    const cat=has(t.category_id)?refs.categories[t.category_id]:null;
    if(!has(t.category_id))errs.push('category_id: wajib diisi.');
    else if(!cat)errs.push('category_id: kategori tidak ditemukan.');
    else{
      if(!active(cat))errs.push('category_id: kategori nonaktif.');
      if(cat.category_type!==t.transaction_type)errs.push('category_id: jenis kategori ('+cat.category_type+') tidak sesuai dengan jenis transaksi ('+t.transaction_type+').');
    }
    if(has(t.subcategory_id)){
      const sub=refs.subcategories[t.subcategory_id];
      if(!sub)errs.push('subcategory_id: subkategori tidak ditemukan.');
      else{if(!active(sub))errs.push('subcategory_id: subkategori nonaktif.');if(sub.category_id!==t.category_id)errs.push('subcategory_id: bukan anak dari kategori yang dipilih.');}
    }
  }
  if(has(t.beneficiary_id)){const b=refs.beneficiaries[t.beneficiary_id];if(!b)errs.push('beneficiary_id: penerima manfaat tidak ditemukan.');else if(!active(b))errs.push('beneficiary_id: penerima manfaat nonaktif.');}
  return errs;
}
function txDedupeHash_(t){const acct=t.transaction_type==='TRANSFER'?t.account_id+'>'+t.to_account_id:t.account_id;return dedupeHash_(t.transaction_date,t.transaction_type,acct,t.amount,t.description);}
