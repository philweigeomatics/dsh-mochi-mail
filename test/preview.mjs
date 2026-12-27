// Optional documentation render using the SVG groups in the installed client.
// Run "node test/preview.mjs --render" on a DSH installation with sharp.
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

if (process.argv.includes('--render')) {
  const sharp = createRequire(join(homedir(),'.dsh','profiles','web','package.json'))('sharp');
  const code = readFileSync(new URL('../client.js',import.meta.url),'utf8');
  const art = code.match(/const mascotArt = \`([\s\S]*?)\`;/)[1] + code.match(/const sparkle = '([^']+)';/)[1];
  // CSS ease-in-out cubic-bezier(.42,0,.58,1).
  const curve = p => {
    let lo=0,hi=1;
    for(let i=0;i<18;i++){
      const t=(lo+hi)/2;
      if(3*t*(1-t)*((1-t)*.42+t*.58)+t**3 < p) lo=t; else hi=t;
    }
    return lo*lo*(3-2*lo);
  };
  const pulse = (p,peak=.5,end=1) => p<=peak ? curve(p/peak) : p>=end ? 0 : curve((end-p)/(end-peak));
  const frames=[];
  for (let n=0;n<34;n++) {
    const p=n/34, hop=pulse(p,.45), nod=pulse(p), fast=pulse(2*p%1), shine=.45+.55*nod;
    const transform=(name,move)=>'class="'+name+'" transform="'+move+'"';
    const figure=art
      .replace('class="mm-hop"',transform('mm-hop','translate(48 '+(86-hop*4)+') scale('+(1.025-.04*hop)+' '+(.97+.04*hop)+') translate(-48 -86)'))
      .replace('class="mm-sprout"',transform('mm-sprout','rotate('+(-7+17*nod)+' 48 26)'))
      .replace('class="mm-letter"',transform('mm-letter','rotate('+(-3+6*fast)+' 48 76) translate(0 '+(-fast)+')'))
      .replace('class="mm-left"',transform('mm-left','translate(0 '+(-4*pulse(2*p%1,.3,.6))+')'))
      .replace('class="mm-right"',transform('mm-right','translate(0 '+(-4*pulse((2*p+.5)%1,.3,.6))+')'))
      .replace('class="mm-star"',transform('mm-star','translate(81 26) scale('+shine+') translate(-81 -26)')+' opacity="'+(.4+.6*nod)+'"');
    const svg='<svg xmlns="http://www.w3.org/2000/svg" width="480" height="480" viewBox="-7 -7 110 110"><rect x="-7" y="-7" width="110" height="110" fill="#F7FAFF"/>'+figure+'</svg>';
    frames.push(await sharp(Buffer.from(svg)).resize(240,240).png().toBuffer());
  }
  const path = fileURLToPath(new URL('../docs/Mochi-at-work.gif',import.meta.url));
  await sharp(frames,{join:{animated:true}}).gif({loop:0,delay:frames.map((_,i)=>i%17===0?50:40),colours:192,dither:0}).toFile(path);
  const {width,pageHeight,pages,delay} = await sharp(path,{animated:true}).metadata();
  console.log({path,width,pageHeight,pages,period:delay.reduce((x,y)=>x+y,0)});
}
