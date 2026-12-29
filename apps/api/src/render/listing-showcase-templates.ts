export type ListingShowcaseCategory="vehicle"|"property"|"jewelry"|"electronics"|"food"|"business"|"general";
export type ListingShowcaseTemplate={category:ListingShowcaseCategory;name:string;kicker:string;accent:string;panel:string;titleSize:number;description:string;};
const TEMPLATES:Record<ListingShowcaseCategory,ListingShowcaseTemplate>={
 vehicle:{category:"vehicle",name:"Automotive Premiere",kicker:"AVAILABLE NOW",accent:"#D9B45B",panel:"#101820",titleSize:48,description:"Dark cinematic automotive look with warm metallic accents."},
 property:{category:"property",name:"Property Signature",kicker:"PROPERTY SHOWCASE",accent:"#C7A879",panel:"#18251F",titleSize:46,description:"Architectural editorial look with warm neutral accents."},
 jewelry:{category:"jewelry",name:"Luxury Atelier",kicker:"DESIGNED TO BE DISCOVERED",accent:"#D8B66A",panel:"#201A18",titleSize:44,description:"Elegant dark luxury presentation with refined gold accents."},
 electronics:{category:"electronics",name:"Tech Focus",kicker:"FEATURED PRODUCT",accent:"#65C7D0",panel:"#101D2B",titleSize:46,description:"Clean modern technology presentation with cool highlights."},
 food:{category:"food",name:"Food Story",kicker:"MADE TO BE ENJOYED",accent:"#E6A45B",panel:"#2B1A14",titleSize:46,description:"Warm appetizing editorial presentation."},
 business:{category:"business",name:"Business Stockroom",kicker:"EXPLORE OUR COLLECTION",accent:"#A8C5AE",panel:"#14251C",titleSize:44,description:"Branded showroom presentation for business inventory."},
 general:{category:"general",name:"Marketplace Essential",kicker:"FEATURED LISTING",accent:"#D9B45B",panel:"#17211B",titleSize:44,description:"Versatile premium marketplace presentation."}
};
export function listingShowcaseTemplate(category:string|null|undefined):ListingShowcaseTemplate{return TEMPLATES[(category||"").toLowerCase() as ListingShowcaseCategory]??TEMPLATES.general;}
export function listingShowcaseCategories(){return Object.values(TEMPLATES);}
