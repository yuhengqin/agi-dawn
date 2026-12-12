// Anonymous site reads use publication; owner data has separate guarded routes.
import type { FastifyInstance, FastifyRequest } from "fastify";
import { READER_TOPIC_FILTERS,type ReaderListQuery,type ReaderTopicQuery } from "@agidawn/contracts/site";
import { loadItemDetail } from "@agidawn/backend/publication/detail";
import { discussions,linkPreview,referenceEvidence } from "@agidawn/backend/publication/references";
import { loadReaderList, ReaderQueryError } from "@agidawn/backend/publication/pool";
import { loadPublicSources } from "@agidawn/backend/publication/sources";
import {listCategories} from "@agidawn/backend/publication/categories";
import { listTopicSummaries, topicBrowseLinks } from "@agidawn/backend/publication/topics";
import { loadChangelog, siteMeta } from "@agidawn/backend/site/meta";
import { loadContact } from "@agidawn/backend/site/contact";
import { loadSiteStats } from "@agidawn/backend/site/stats";
import { looseQuery, sendProblem } from "../http/respond.ts";
import { siteHandler } from "../http/site-handler.ts";
import { registerFeedback } from "./feedback.ts";
import {registerEngagement} from "./engagement.ts";

function listQuery(req:FastifyRequest):ReaderListQuery {
  const q=looseQuery(req);
  const allowed=new Set([...READER_TOPIC_FILTERS,"topic","page","limit"]);
  if(Object.keys(q).some(key=>!allowed.has(key))) throw new ReaderQueryError("unknown article filter");
  for(const key of ['page','limit'])if(q[key]!==undefined&&!/^[1-9]\d*$/.test(q[key]!))throw new ReaderQueryError("invalid article pagination");
  return {...q,...(q.limit===undefined?{}:{limit:Number(q.limit)}),...(q.page===undefined?{}:{page:Number(q.page)})} as ReaderListQuery;
}

function topicQuery(req:FastifyRequest):ReaderTopicQuery {
  const query=looseQuery(req),allowed=new Set<string>(READER_TOPIC_FILTERS);
  if(Object.keys(query).some(key=>!allowed.has(key)))throw new ReaderQueryError('unknown topic filter');
  return query;
}

export function registerSite(app:FastifyInstance) {
  app.get("/api/site/meta",siteHandler(async()=>siteMeta()));
  app.get("/api/site/articles",siteHandler(async req=>loadReaderList(listQuery(req))));
  app.get("/api/site/sources",siteHandler(async()=>({items:await loadPublicSources()})));
  app.get("/api/site/categories",siteHandler(async()=>({items:await listCategories()})));
  app.get("/api/site/items/:id",siteHandler(async(req,reply)=>{
    const id=(req.params as {id:string}).id;
    const result=/^[\w-]{1,80}$/.test(id)?await loadItemDetail(id):{kind:"not_found" as const};
    if(result.kind==="not_found") return sendProblem(req,reply,{status:404,code:"not_found",detail:"article not found"});
    return result.item;
  }));
  app.get("/api/site/items/:id/references/:target",siteHandler(async(req,reply)=>{
    const {id,target}=req.params as {id:string;target:string};
    const evidence=[id,target].every(value=>/^[\w-]{1,80}$/.test(value))?await referenceEvidence(id,target):null;
    return evidence??sendProblem(req,reply,{status:404,code:"not_found",detail:"reference not found"});
  }));
  app.get("/api/site/items/:id/preview/:key",siteHandler(async(req,reply)=>{
    const {id,key}=req.params as {id:string;key:string};
    const result=/^[\w-]{1,80}$/.test(id)&&/^[a-f0-9]{64}$/.test(key)?await linkPreview(id,key):null;
    return result??sendProblem(req,reply,{status:404,code:"not_found",detail:"linked article not found"});
  }));
  app.get("/api/site/items/:id/discussions",siteHandler(async(req,reply)=>{
    const {id}=req.params as {id:string};
    const items=/^[\w-]{1,80}$/.test(id)?await discussions(id):null;
    return items?{items}:sendProblem(req,reply,{status:404,code:"not_found",detail:"article not found"});
  }));
  app.get("/api/site/topics",siteHandler(async req=>listTopicSummaries(topicQuery(req))));
  app.get("/api/site/search/suggestions",siteHandler(async()=>({topics:await topicBrowseLinks()})));
  app.get("/api/site/contact",siteHandler(loadContact));
  app.get("/api/site/changelog",siteHandler(async()=>loadChangelog()));
  app.get("/api/site/stats",siteHandler(async()=>loadSiteStats()));
  registerFeedback(app);
  registerEngagement(app);
}
