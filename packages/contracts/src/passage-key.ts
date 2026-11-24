import {createHash} from 'node:crypto';
import type {ReaderItemDetail} from './site.ts';

/** Permanent identity used in saved ranges and public passage links. Both server loaders hash the rendered body. */
export function passageBodyKey(body:ReaderItemDetail['body']){
  return body?createHash('sha256').update('passage-v1\0'+body.language+'\0'+body.html).digest('hex'):null;
}
