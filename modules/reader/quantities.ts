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
