// The database driver can include the raw connection string in initialization errors.
async function main(){
  const {closeDb}=await import('@agidawn/backend/db');
  try{
    const {installModules}=await import('@agidawn/backend/modules');
    const {SERVER_MODULES}=await import('@agidawn/site/modules/server');
    const {checkReaderConsistency}=await import('./reader-consistency.ts');
    installModules(SERVER_MODULES);
    const report=await checkReaderConsistency();
    console.log(JSON.stringify(report,null,2));
    if(report.errors.length)process.exitCode=2;
  }finally{await closeDb();}
}

if(import.meta.main)main().catch(error=>{
  const code=error?.code;
  console.error('一致性检查未完成。请核对数据库连接、权限和迁移状态。',typeof code==='string'&&/^[A-Z0-9_]+$/.test(code)?code:'');
  process.exitCode=1;
});
