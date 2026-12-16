import {z} from "zod";
import {sql,type Tx} from "../db.ts";
import {audit,Conflict} from "../audit.ts";
import {publishArticleTx,setSeoDecision} from "../publication/publish.ts";
import {emit} from "../modules.ts";
import {categoryExists} from "../publication/categories.ts";
const reason=z.string().trim().min(1).max(2000);
const version=z.number().int().nonnegative();
async function overrideRow(id:string,tx:Tx){
  if(!(await tx`SELECT 1 FROM articles WHERE id=${id} AND deleted_at IS NULL FOR UPDATE`).length)throw Object.assign(new Error("内容不存在"),{statusCode:404});
  const [row]=await tx`SELECT fields,visibility,version FROM editorial_overrides WHERE article_id=${id}`;
  return row??{fields:{},visibility:null,version:0};
}
export async function setVisibility(id:string,input:{visibility:"public"|"summary-only"|"withdrawn";reason:string;version:number},actor:string){
  z.object({visibility:z.enum(["public","summary-only","withdrawn"]),reason,version}).strict().parse(input);
  return sql.begin(async tx=>{
    const before=await overrideRow(id,tx);if(before.version!==input.version)throw new Conflict("人工设置已改变，请刷新后再操作");
    await tx`INSERT INTO editorial_overrides(article_id,visibility,reason,version,updated_by) VALUES (${id},${input.visibility},${input.reason},1,${actor})
      ON CONFLICT(article_id) DO UPDATE SET visibility=EXCLUDED.visibility,reason=EXCLUDED.reason,version=editorial_overrides.version+1,updated_by=EXCLUDED.updated_by,updated_at=now()`;
    const result=await publishArticleTx(tx,id);
    await emit("articleChanged",{id,kind:"content",reduced:result?.reduced,reason:"manual visibility"},tx);
    await audit(actor,"content.visibility","content:"+id,input.reason,{visibility:before.visibility},{visibility:input.visibility},{db:tx});
    return result;
  });
}
const fieldsSchema=z.object({title:z.string().trim().min(1).max(300),summary:z.string().max(2000),category:z.string().min(1).max(80).nullable(),tags:z.array(z.string().trim().min(1).max(60)).max(20)}).partial().strict();
export async function overrideFields(id:string,input:{fields:unknown;clear?:string[];reason:string;version:number},actor:string){
  return sql.begin(tx=>overrideFieldsTx(tx,id,input,actor));
}
export async function overrideFieldsTx(tx:Tx,id:string,input:{fields:unknown;clear?:string[];reason:string;version:number},actor:string){
  z.object({reason,version,fields:z.unknown(),clear:z.array(z.enum(["title","summary","category","tags"])).optional()}).strict().parse(input);
  const fields=fieldsSchema.parse(input.fields??{});
  if(fields.category&&!await categoryExists(fields.category,tx))throw Object.assign(new Error("分类不存在"),{statusCode:400});
  if(fields.category==="uncategorized")fields.category=null;
  const before=await overrideRow(id,tx);if(before.version!==input.version)throw new Conflict("人工设置已改变，请刷新后再操作");
  const next={...before.fields,...fields};for(const key of input.clear??[])delete next[key];
  await tx`INSERT INTO editorial_overrides(article_id,fields,reason,version,updated_by) VALUES (${id},${tx.json(next)},${input.reason},1,${actor})
    ON CONFLICT(article_id) DO UPDATE SET fields=EXCLUDED.fields,reason=EXCLUDED.reason,version=editorial_overrides.version+1,updated_by=EXCLUDED.updated_by,updated_at=now()`;
  const result=await publishArticleTx(tx,id);
  if(result?.changed)await emit("articleChanged",{id,kind:"content",reduced:result.reduced,reason:"manual correction"},tx);
  await audit(actor,"content.override","content:"+id,input.reason,before.fields,next,{db:tx});return result;
}
export async function setSeoIndexed(id:string,input:{indexed:boolean;reason:string},actor:string){
  z.object({indexed:z.boolean(),reason}).strict().parse(input);
  return sql.begin(async tx=>{
    if (!(await tx`SELECT 1 FROM articles WHERE id=${id} AND deleted_at IS NULL FOR UPDATE`).length) return null;
    const [before]=await tx`SELECT indexable FROM publications WHERE article_id=${id} FOR UPDATE`;if(!before)return null;
    const result=await setSeoDecision(tx,id,input.indexed);
    await audit(actor,"content.seo","content:"+id,input.reason,{indexed:before.indexable},{indexed:input.indexed},{db:tx});return result;
  });
}
