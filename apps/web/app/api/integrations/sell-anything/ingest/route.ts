import{createHmac,timingSafeEqual}from"node:crypto";import{NextRequest,NextResponse}from"next/server";import{z}from"zod";import{prisma,brandService}from"@baza/api";
export const runtime="nodejs";
const schema=z.object({schemaVersion:z.literal("1.0"),event:z.literal("marketplace.content.approved"),idempotencyKey:z.string().min(10).max(160),source:z.object({brand:z.literal("Sell Anything.lk"),studio:z.literal("Human Studio"),listingId:z.string().min(1),listingUrl:z.string().url()}),content:z.object({platform:z.enum(["INSTAGRAM","FACEBOOK","YOUTUBE","TIKTOK"]),caption:z.string().min(1).max(5000),hashtags:z.array(z.string().max(100)).max(20),approvedAt:z.string().datetime()}),listing:z.object({title:z.string().min(1).max(180),description:z.string().max(1500),priceLkr:z.number().nonnegative().nullable(),priceNegotiable:z.boolean(),city:z.string().max(100),district:z.string().max(100)}),consent:z.object({sellerGranted:z.literal(true),grantedAt:z.string().datetime()}),policy:z.object({humanApprovalRequired:z.literal(true),publishingAuthorized:z.literal(false),privateSellerContactIncluded:z.literal(false)})});
function safeEqual(a:string,b:string){const x=Buffer.from(a),y=Buffer.from(b);return x.length===y.length&&timingSafeEqual(x,y);}
export async function POST(req:NextRequest){
 const secret=process.env.SELL_ANYTHING_INGEST_SECRET;if(!secret||secret.length<32)return NextResponse.json({error:"Integration receiver is not configured."},{status:503});
 const timestamp=req.headers.get("x-baza-timestamp")||"",signature=req.headers.get("x-baza-signature")||"",event=req.headers.get("x-baza-event"),key=req.headers.get("idempotency-key")||"";
 if(event!=="marketplace.content.approved"||!/^\d{10}$/.test(timestamp)||!key)return NextResponse.json({error:"Missing or invalid integration headers."},{status:400});
 if(Math.abs(Math.floor(Date.now()/1000)-Number(timestamp))>300)return NextResponse.json({error:"Request timestamp expired."},{status:401});
 const raw=await req.text();if(raw.length>20000)return NextResponse.json({error:"Payload too large."},{status:413});
 const expected="sha256="+createHmac("sha256",secret).update(timestamp+"."+raw).digest("hex");if(!safeEqual(signature,expected))return NextResponse.json({error:"Invalid request signature."},{status:401});
 let parsed;try{parsed=schema.safeParse(JSON.parse(raw));}catch{return NextResponse.json({error:"Invalid JSON payload."},{status:400});}
 if(!parsed.success)return NextResponse.json({error:"Payload did not match the integration contract.",issues:parsed.error.issues.map(x=>({path:x.path,message:x.message}))},{status:400});
 const data=parsed.data;if(data.idempotencyKey!==key||!key.startsWith("sell-anything:"))return NextResponse.json({error:"Idempotency key mismatch."},{status:400});
 const slug="sell-anything";const accountId=await brandService.getHouseAccountId();
 const brand=await brandService.register({accountId,slug,name:"Sell Anything.lk",niche:"Sri Lankan multi-category marketplace — products, vehicles, property, services, jobs and local businesses",audience:"GENERAL",contentMode:"DRIVE_LIBRARY",enabledPlatforms:[data.content.platform]});
 const topic="[SELL-ANYTHING:"+key+"] "+data.listing.title;
 const existing=await prisma.contentItem.findFirst({where:{brandId:brand.id,topic:{startsWith:"[SELL-ANYTHING:"+key+"]"}},select:{id:true,status:true}});
 if(existing)return NextResponse.json({success:true,duplicate:true,brand:{slug:brand.slug,name:brand.name},contentItem:{id:existing.id,status:existing.status},message:"This listing campaign was already received. No duplicate was created."});
 const item=await prisma.contentItem.create({data:{brandId:brand.id,platform:data.content.platform,topic,caption:[data.content.caption,"",data.content.hashtags.join(" ")].join("\n"),status:"IDEA",madeForKids:false}});
 return NextResponse.json({success:true,duplicate:false,brand:{slug:brand.slug,name:brand.name},contentItem:{id:item.id,status:item.status},message:"Campaign received into Human Studio as an IDEA. A Human Studio team member must review and move it through the normal approval workflow. Nothing was published."},{status:201});
}
