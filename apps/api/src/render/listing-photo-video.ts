import{execFile}from"node:child_process";import{promisify}from"node:util";import{mkdtemp,readFile,rm,writeFile}from"node:fs/promises";import{tmpdir}from"node:os";import{join}from"node:path";import{resolveFfmpegPath}from"./ffmpeg-path.js";import{listingShowcaseTemplate,type ListingShowcaseCategory}from"./listing-showcase-templates.js";
const run=promisify(execFile);const MAX_IMAGE=8*1024*1024,MAX_TOTAL=32*1024*1024;
export type ListingPhoto={bytes:Buffer;altText:string};
function safeText(v:string,max=100){return v.replace(/[\u0000-\u001f]/g," ").replace(/\s+/g," ").trim().slice(0,max);}
export async function renderListingPhotoVideo(input:{brandSlug:string;contentId:string;title:string;subtitle:string;photos:ListingPhoto[];aspect?:"9:16"|"1:1"|"16:9";category?:ListingShowcaseCategory|string;priceLabel?:string|null}){
 if(!input.photos.length||input.photos.length>8)throw new Error("Provide between 1 and 8 listing photos.");
 if(input.photos.some(p=>p.bytes.length<100||p.bytes.length>MAX_IMAGE)||input.photos.reduce((n,p)=>n+p.bytes.length,0)>MAX_TOTAL)throw new Error("Listing photo size limit exceeded.");
 const aspect=input.aspect??"9:16";const [w,h]=aspect==="9:16"?[720,1280]:aspect==="1:1"?[1080,1080]:[1280,720];const template=listingShowcaseTemplate(input.category);const dir=await mkdtemp(join(tmpdir(),"baza-listing-video-"));
 try{const inputs:string[]=[];for(let i=0;i<input.photos.length;i++){const p=join(dir,"photo-"+i+".jpg");await writeFile(p,input.photos[i].bytes);inputs.push(p);}
 const titlePath=join(dir,"title.txt"),kickerPath=join(dir,"kicker.txt"),metaPath=join(dir,"meta.txt");
 await writeFile(titlePath,safeText(input.title,80));await writeFile(kickerPath,template.kicker);await writeFile(metaPath,safeText([input.priceLabel,input.subtitle].filter(Boolean).join("  ·  "),100));
 const ffmpeg=await resolveFfmpegPath(),duration=3.5,frames=105,filters:string[]=[];
 const panelY=Math.round(h*0.78),titleY=Math.round(h*0.82),metaY=Math.round(h*0.91),font=Math.max(26,Math.round(w*0.043));
 inputs.forEach((_,i)=>{filters.push(`[${i}:v]scale=${w*2}:${h*2}:force_original_aspect_ratio=increase,crop=${w*2}:${h*2},zoompan=z='min(zoom+0.0008,1.08)':d=${frames}:s=${w}x${h}:fps=30,setsar=1,drawbox=x=0:y=${panelY}:w=w:h=${h-panelY}:color=${template.panel}@0.88:t=fill,drawbox=x=48:y=${panelY+22}:w=5:h=30:color=${template.accent}:t=fill,drawtext=textfile='${kickerPath}':fontcolor=${template.accent}:fontsize=${Math.max(16,Math.round(w*0.022))}:x=68:y=${panelY+24},drawtext=textfile='${titlePath}':fontcolor=white:fontsize=${font}:x=48:y=${titleY}:shadowcolor=black@0.6:shadowx=2:shadowy=2:line_spacing=5,drawtext=textfile='${metaPath}':fontcolor=white@0.88:fontsize=${Math.max(17,Math.round(w*0.024))}:x=48:y=${metaY}[v${i}]`);});
 const concat=inputs.map((_,i)=>`[v${i}]`).join("")+`concat=n=${inputs.length}:v=1:a=0[outv]`;const graph=filters.join(";")+";"+concat;const out=join(dir,"showcase.mp4");
 const args=["-y",...inputs.flatMap(p=>["-loop","1","-t",String(duration),"-i",p]),"-filter_complex",graph,"-map","[outv]","-an","-c:v","libx264","-preset","veryfast","-crf","23","-pix_fmt","yuv420p","-movflags","+faststart",out];
 await run(ffmpeg,args,{timeout:180000,maxBuffer:16*1024*1024});const bytes=await readFile(out);if(bytes.length>80*1024*1024)throw new Error("Rendered video exceeded the upload limit.");
 if(process.env.BLOB_READ_WRITE_TOKEN){const{put}=await import("@vercel/blob");const blob=await put(`renders/${input.brandSlug}/marketplace-${input.contentId}-${aspect.replace(":","x")}.mp4`,bytes,{access:"public",contentType:"video/mp4",addRandomSuffix:true});return{url:blob.url,bytes:bytes.length,aspect,seconds:duration*inputs.length,template:template.name,category:template.category};}
 return{url:null,bytes:bytes.length,aspect,seconds:duration*inputs.length,template:template.name,category:template.category};
 }finally{await rm(dir,{recursive:true,force:true});}
}
