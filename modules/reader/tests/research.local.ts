// Optional offline test for the installed multilingual model. No web server or database.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {encode,localModelAvailable} from '../research/local.ts';
import {queries,relevance} from '../research/rank.ts';

const pairs=[
 ['进程意外退出后如何继续未完成的步骤','After a crash, resume unfinished tasks by reading the last checkpoint and replaying the log.'],
 ['什么办法能减少大模型生成第一个字的等待时间','Time to first token falls when repeated prompt prefixes are served from the cache.'],
 ['为什么长对话里的助手会忘掉最早的要求','When the context window fills, old instructions are often evicted from the conversation.'],
 ['怎么避免把同一个订单扣款两遍','An idempotency key prevents a retried purchase from charging a card twice.'],
 ['分词器如何处理从未见过的单词','Subword tokenization splits unfamiliar words into smaller units that appear in the vocabulary.'],
 ['传入一百万个词元要花多少钱','Our input price is $3 per million tokens, excluding cached inputs.'],
 ['如何知道评测题已经出现在训练数据中','A benchmark contamination audit checks whether the examples were also present in the training corpus.'],
 ['怎样保证生成的答案能追溯到原始材料','Every generated claim must cite a verbatim quote from one of the retrieved documents.'],
 ['What can reduce the time needed to restore a database?','将较大的数据库备份拆成多个文件，再并行恢复可以减少等待时间。'],
 ['How can I preserve progress between separate coding sessions?','每个编程会话结束之前，都要写下已完成的工作和下一步计划，供下次接手。'],
 ['What goes wrong if all model reviewers share the same blind spot?','由相同模型担任审稿人时，几次复核可能会重复忽略同一处错误。'],
 ['What prevents two people from accidentally replacing each other’s edits?','两位编辑同时更新笔记时，系统会检查版本号并保留发生冲突的草稿。'],
 ['How is retrieval performed across languages?','多语言嵌入模型把中文问题和英文文章编码为向量，用余弦相似度找出相近段落。'],
 ['What happens to data when a solid state drive wears out?','固态硬盘的闪存单元达到寿命上限后，写入可能失败，造成数据丢失。'],
 ['What keeps the CPU from waiting for memory?','处理器可以预取下一批数据，减少等待主内存返回的时间。'],
 ['How should I check whether the backup actually works?','为了确认备份可用，应当把数据库和资源文件成组恢复到隔离环境，再尝试打开历史文章。'],
 ['怎样缩短网页第一次打开需要的时间','Sending the initial HTML from the server lets a browser display content before downloading all the JavaScript.'],
 ['录音里夹了很多杂音怎样还原说话内容','A speech enhancer uses a spectral mask to suppress background noise without distorting the speaker.'],
 ['为什么不同地区的同事看到的会议日期不一致','Storing a time without its UTC offset can move a scheduled meeting into the previous day for remote participants.'],
 ['如何找到慢查询究竟慢在什么步骤','Use EXPLAIN ANALYZE to inspect the time spent scanning, joining and sorting rows in a SQL query.'],
 ['有没有办法把磁盘里的重复照片找出来','Computing a perceptual hash for each picture helps locate visually identical files even after resizing.'],
 ['光线弱的时候摄像头怎么拍清楚','A longer exposure collects more light at night, but the camera must remain still to avoid blur.'],
 ['如何处理大量用户同时抢购最后一件商品','Reserve inventory with an atomic conditional update so only one customer can purchase the final item in stock.'],
 ['视频通话里声音跟画面对不上怎么排查','Compare audio timestamps against video presentation times to measure how far the two streams have drifted apart.'],
 ['怎样缓解远程协作缺乏面对面交流的问题','Distributed teams can share short recorded walkthroughs and leave written decisions for colleagues in other offices.'],
 ['为什么用更多显卡训练也不一定更快','Network synchronization between GPUs can dominate the time saved by dividing computation among additional accelerators.'],
 ['How can we measure the power used by an idle machine?','测量待机耗电时，先停下所有计算任务，再用插座功率计连续记录一小时的读数。'],
 ['What makes a font difficult to read on a small display?','屏幕尺寸较小时，过细的笔画和过紧的字距会使文字难以辨认。'],
 ['How can I stop notifications from interrupting my sleep?','将手机的勿扰时间设为晚上十点到次日早晨七点，紧急来电除外。'],
 ['How can we keep birds from hitting glass windows?','为了防止鸟类误撞玻璃，在窗户外侧贴上间距较小的醒目标记。'],
 ['Why might a website show outdated information after publishing?','更新网站后，如果浏览器仍在使用旧缓存，读者会继续看到上一个版本的页面。'],
 ['Why is my application showing random symbols instead of Chinese characters?','读取文件时选错字符编码，程序会把原来的汉字显示成乱码。'],
 ['How can we compress a photograph without losing fine detail?','保存照片时采用无损压缩格式，可以保留原有像素和微小细节。'],
 ['What can shorten the wait in a busy customer support queue?','将简单咨询分流给自助服务系统，能够缩短客户等候人工客服的时间。'],
 ['How can we estimate when the next train will arrive?','利用列车的位置和实时速度，可以估计它到达下一站的时间。'],
 ['What causes the battery to drain quickly in cold weather?','低温减慢了电池内部的化学反应，手机在冬季可用的电量会明显减少。'],
] as const;
const unrelated=[
  '如何做苹果派','最新的天气预报是怎样的','Olympic swimming records','如何在家制作酸奶','长江有多少条支流',
  '无土栽培土豆可行吗','论语是谁编写的','南极冰川融化对海洋有什么影响','What are the rules of badminton?',
  'How can I make a wool blanket?','When did Mozart write his last opera?','Can dogs safely eat grapes?',
  'Where are most of the world’s diamonds mined?',
];

test('manual retrieval finds the expected evidence across languages and can return an empty result',async t=>{
  assert.ok(localModelAvailable(),'请先安装本机语义模型，或指定 READER_MODEL_DIR。');
  const documents=pairs.map(([,text])=>text);
  const vectors=await encode(documents,'passage');
  let first=0,top3=0,other=0;
  const questions=[...pairs.map(([question])=>question),...unrelated];
  for(const [index,question] of questions.entries()){
    // Match the interactive API. Dynamic quantization can change scores when questions share a batch.
    const [query]=await queries([question],true);
    const results=documents.map((text,i)=>({i,score:relevance(query,text,vectors,i)}))
      .filter(hit=>hit.score>0).sort((a,b)=>b.score-a.score);
    if(index>=documents.length){
      if(results.length){other++;t.diagnostic('无关问题返回材料　'+question);}
    }else{
      if(results[0]?.i===index)first++;
      if(results.slice(0,3).some(hit=>hit.i===index))top3++;
      else t.diagnostic('预期段落未进前三　'+question);
    }
  }
  t.diagnostic(`首条命中 ${first}/${pairs.length}，前三条命中 ${top3}/${pairs.length}，无关问题返回材料 ${other}/${unrelated.length}`);
  // Leave room for quantization differences between CPUs. A broken model or empty index must not pass.
  assert.ok(top3>=pairs.length*.75);
  assert.ok(other<=2);
});
