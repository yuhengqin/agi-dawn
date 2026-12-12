const powers:Record<string,number>={thousand:3,million:6,billion:9,trillion:12,千:3,万:4,十万:5,百万:6,千万:7,亿:8,十亿:9,万亿:12};
// Compare decimal strings without rounding very large values or introducing floating-point drift.
function decimal(value:string,scale:number){
  const [whole,tail='']=value.replaceAll(',','').split('.');
  const digits=(whole+tail).replace(/^0+/,'');
  if(!digits)return '0';
  const significant=digits.replace(/0+$/,'');
  return significant+'e'+(scale-tail.length+digits.length-significant.length);
}

const rateScale:Record<string,number>={k:3,m:6,b:9,...powers};
const tokenRate=/(?:\bper\b|\/|每)\s*(?:(\d+(?:\.\d+)?)\s*)?(million|billion|thousand|[kmb]|十亿|千万|百万|十万|万|亿|千)?\s*个?\s*(?:(?:input|output|cached|输入|输出|缓存)\s*)?(?:tokens?\b|词元|令牌|代币)/gu;

// Count the denominator separately so "per million tokens", "/ 1M tokens" and "每 100 万个 token"
// have one comparable value, independent of how many digits appear in the text.
export function quantities(text:string){
  const rates:string[]=[];
  const value=text.normalize('NFKC').toLowerCase().replace(/\s+/g,' ').replace(/(?<=\d),(?=\d{3}\b)/g,'')
    .replace(tokenRate,(_,amount:string|undefined,unit:string|undefined)=>{
      rates.push(decimal(amount??'1',rateScale[unit??'']??0));
      return ' ';
    })
    .replace(/\b(?:usd|(?:us )?dollars?)\b/g,'美元').replace(/\bpercentage points?\b/g,'个百分点').replace(/\bpercent\b/g,'%')
    .replace(/\b(?:eur|euros?)\b/g,'欧元').replace(/\bgbp\b/g,'英镑');
  const matches=value.matchAll(/(\$|€|£|¥|美元|欧元|英镑|百分之)?\s*(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:\s*(million\b|billion\b|trillion\b|thousand\b|万亿|十亿|千万|百万|十万|万|亿|千))?(?:\s*(%|美元|美金|欧元|英镑|日元|人民币|元|个百分点))?/gu);
  const figures=Array.from(matches,([,prefix,whole,tail,power,suffix])=>{
    const n=decimal(whole!+(tail?'.'+tail:''),powers[power??'']??0);
    const unit=prefix??suffix;
    const percent=unit==='个百分点'?'points':unit==='%'||unit==='百分之'?'percent':null;
    const money=unit&&!percent?({'$':'美元','€':'欧元','£':'英镑','美金':'美元'} as Record<string,string>)[unit]??unit:null;
    return {n,percent,money};
  });
  return {figures,rates:rates.sort()};
}

// These additional wordings are for research only. Translation findings are part of the
// paid review identity, so changing them here would invalidate saved reviews.
const tokenFirst=/(?:tokens?\b|词元|令牌|代币)\s*(?:的?(?:价格|费用|费率|单价)(?:是|为)?)?\s*(每\s*(?:\d+(?:\.\d+)?\s*|一)?(?:十亿|千万|百万|十万|万|亿|千|[kmb])\s*个?)(?=\s*(?:收|价|费|需|[¥$€£\d,。]|$))/gu;

export function researchQuantities(text:string){
  return quantities(text.normalize('NFKC').toLowerCase()
    .replace(tokenFirst,'$1 token ')
    .replace(/(\bper\b|\/|每)\s*(?:one\b|一)\s*(?=million|billion|thousand|[kmb]|十亿|千万|百万|十万|万|亿|千)/gu,'$1 ')
    .replace(/(?:\bcached\b|缓存)\s*(?=(?:input|output|输入|输出)\s*(?:tokens?\b|词元|令牌|代币))/gu,''));
}

// Only a single price and basis in the same clause can support a price claim. Retain
// decimal points and thousands separators when splitting a bilingual price list.
function priceClauses(text:string){
  const clauses=text.normalize('NFKC').toLowerCase().replace(/(?<=\d),(?=\d{3}\b)/g,'')
    .split(/[。;!?\n]|\.(?!\d)/u);
  return clauses.flatMap(sentence=>{
    const {rates,figures}=researchQuantities(sentence);
    // A comma can separate a single denominator from its price ("每百万输入 token，收费 3 美元").
    const count=figures.filter(f=>f.money).length;
    const sharedBasis=rates.length>0&&count>0&&rates.length!==count;
    const parts=rates.length>1||count>1
      ?sentence.split(/[,、]|\b(?:and|while|but|whereas|versus)\b|以及|而/u):[sentence];
    return parts.flatMap(part=>{
      const values=parts.length===1?{rates,figures}:researchQuantities(part);
      const prices=values.figures.filter(f=>f.money);
      if(!prices.length&&!values.rates.length)return [];
      const input=/\binputs?\b|输入/.test(part),output=/\boutputs?\b|输出/.test(part);
      const cached=/\bcached\b|缓存/.test(part);
      const role=(cached?'cached':'')+(input?'input':output?'output':'');
      const unclearBasis=!values.rates.length&&/(?:每|\bper\b|\/)\s*(?:\d|一|千|万|百|亿|million|thousand|billion)/u.test(part);
      return [{role,price:prices[0],basis:values.rates[0],
        ambiguous:sharedBasis||unclearBasis||input&&output||prices.length>1||values.rates.length>1}];
    });
  });
}

export function supportsTokenPrices(quote:string,answer:string){
  const evidence=priceClauses(quote).filter(c=>!c.ambiguous&&c.basis&&c.price);
  const roles=new Set(evidence.map(c=>c.role));
  const claims=priceClauses(answer);
  const paired=claims.some(c=>c.price)&&claims.some(c=>c.basis);
  return claims.every(claim=>!claim.ambiguous&&(!paired||claim.basis&&claim.price)&&evidence.some(ref=>
    (claim.role?claim.role===ref.role:roles.size===1)
    &&(!claim.basis||claim.basis===ref.basis)
    &&(!claim.price||claim.price.money===ref.price?.money&&claim.price.n===ref.price.n)));
}
