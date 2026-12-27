import { NextResponse } from 'next/server';
import { prisma } from '@baza/api';
import { timingSafeEqual } from 'node:crypto';
export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';
function safeEqual(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
function parseResult(value:string|null){if(!value)return null;try{return JSON.parse(value);}catch{return null;}}
function safePreviewUrl(value:string|null){if(!value)return null;try{const u=new URL(value);return u.protocol==='https:'&&u.hostname.endsWith('.public.blob.vercel-storage.com')?u.toString():null;}catch{return null;}}
export async function GET(request: Request) {
  const secret = process.env.SELL_ANYTHING_SHARED_SECRET;
  if (!secret) return NextResponse.json({ error: 'Receiver is not configured.' }, { status: 503 });
  const supplied = request.headers.get('x-baza-status-secret') ?? '';
  if (!safeEqual(supplied,secret)) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  const url = new URL(request.url);
  const externalTaskId = url.searchParams.get('taskId');
  if (!externalTaskId) return NextResponse.json({error:'taskId is required.'},{status:400});
  const task = await prisma.sellAnythingTask.findUnique({where:{externalTaskId},select:{externalTaskId:true,title:true,status:true,result:true,createdAt:true,updatedAt:true}});
  if (!task) return NextResponse.json({error:'Task not found.'},{status:404});
  const result = parseResult(task.result);
  const contentItemId = typeof result?.contentItemId==='string'?result.contentItemId:null;
  const contentItem = contentItemId ? await prisma.contentItem.findFirst({
    where:{id:contentItemId,brand:{slug:process.env.SELL_ANYTHING_BRAND_SLUG||'sell-anything'}},
    select:{id:true,topic:true,caption:true,status:true,assetPath:true,coverPath:true,updatedAt:true}
  }) : null;
  const previewUrl = safePreviewUrl(contentItem?.assetPath??null);
  const coverPreviewUrl = safePreviewUrl(contentItem?.coverPath??null);
  const mediaReady = Boolean(previewUrl);
  const status = mediaReady ? 'DRAFT_READY' : task.status;
  return NextResponse.json({
    task:{externalTaskId:task.externalTaskId,title:task.title,status,createdAt:task.createdAt,updatedAt:task.updatedAt},
    creative:{contentItemId:contentItem?.id??contentItemId,status:contentItem?.status??'NOT_FOUND',topic:contentItem?.topic??null,caption:contentItem?.caption??null,mediaReady,previewUrl,coverPreviewUrl,updatedAt:contentItem?.updatedAt??null},
    message:mediaReady?'A media preview is available for human review.':'Creative brief is queued in Human Studio; media preview is not ready yet.'
  });
}
