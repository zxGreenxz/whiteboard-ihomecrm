import {upload} from "./index.ts";
const uuid="aaaaaaaa-bbbb-4ccc-8ddd-000000000001",path=uuid+"/"+uuid+".jpg";
const env=(k:string)=>k==="SUPABASE_URL"?"https://qa.invalid":"mock";
function check(value:unknown){if(!value)throw Error("Sai kết quả")}
const req=(value=uuid.repeat(2),data=new Uint8Array([255,216,255,...Array(150).fill(0),255,217]))=>new Request("https://qa.invalid",{method:"POST",body:data,headers:{"Content-Type":"image/jpeg","x-crew-job":uuid,"x-crew-link":value}});
Deno.test("Thiếu link, ảnh sai hoặc quá dung lượng không gọi máy chủ",async()=>{
 let count=0;
 const fake:typeof fetch=()=>{count++;return Promise.resolve(new Response())};
 check((await upload(req(""),fake,env)).status===403);
 check((await upload(req(undefined,new Uint8Array(500)),fake,env)).status===400);
 check((await upload(req(undefined,new Uint8Array(5242881)),fake,env)).status===413);
 check(count===0);
});
Deno.test("Chỉ gửi JPEG sau khi máy chủ xác nhận phòng và cấp đường dẫn",async()=>{
 for(const mode of ["denied","invalid","ok"]){
 const calls:string[]=[];
 const fake:typeof fetch=async (url,init)=>{
 calls.push(String(url));
 if(calls.length===1){
 check(String(url).endsWith("/rpc/crew_work_v1"));
 check(new Headers(init?.headers).get("Content-Profile")==="public");
 check(JSON.parse(String(init?.body)).p_job===uuid);
 return Response.json({path:mode==="invalid"?"invalid":path},{status:mode==="denied"?403:200});
 }
 check(init?.body instanceof Blob&&init.body.type==="image/jpeg");
 check(new Headers(init?.headers).get("x-crew-link")===null);
 check(String(url).endsWith("cleaning-evidence/"+path));
 return new Response();
 };
 const r=await upload(req(),fake,env);
 check(r.status===(mode==="ok"?200:mode==="denied"?403:503));
 check(calls.length===(mode==="ok"?2:1));
 check(!JSON.stringify(await r.json()).includes("mock"));
 }
});

const soundRequest = (mime: string, head: number[], size = 300, includePhoto = true) => {
  const form = new FormData();
  const samples = new Uint8Array(size);
  samples.set(head);
  if (includePhoto) {
    form.append("photo", new Blob([new Uint8Array([255,216,255,...Array(150).fill(0),255,217])], {type:"image/jpeg"}), "room.jpg");
  }
  form.append("voice", new Blob([samples], {type:mime}), "recording");
  return new Request("https://qa.invalid",{method:"POST", headers:{"x-crew-link":uuid.repeat(2),"x-crew-job":uuid}, body:form});
};
Deno.test("Ghi âm phải kèm ảnh, đúng định dạng và tối đa 2 MB",async()=>{
  let count=0;
  for (const r of [
    soundRequest("audio/webm", [0,0,0,0]),
    soundRequest("audio/ogg", [79,103,103,83], 2097153),
    soundRequest("audio/ogg", [79,103,103,83], 200, false),
    soundRequest("text/html", [79,103,103,83]),
  ]) check((await upload(r,async()=>{count++;return new Response()},env)).status===400);
  check(count===0);
});
Deno.test("Ảnh và tiếng chung một mã máy chủ, không trả đường dẫn nếu thiếu một trong hai",async()=>{
  for(const [mime,head] of [
    ["audio/webm",[26,69,223,163]],["audio/mp4",[0,0,0,12,102,116,121,112]],["audio/ogg",[79,103,103,83]],
  ] as const) {
    for (const mode of ["ok","no_permission","photo_error","sound_error"]) {
      const calls:string[]=[];
      const res=await upload(soundRequest(mime,[...head]),async (url,init)=>{
        calls.push(String(url));
        if(calls.length===1)return Response.json({path},{status:mode==="no_permission"?403:200});
        const sound=calls.length===3;
        check(String(url).endsWith("cleaning-evidence/"+path+(sound?".voice":"")));
        check(new Headers(init?.headers).get("Content-Type")===(sound?mime:"image/jpeg"));
        check(new Headers(init?.headers).get("x-upsert")==="false");
        check(!new Headers(init?.headers).has("x-crew-link"));
        return new Response(null,{status:(sound?mode==="sound_error":mode==="photo_error")?500:200});
      },env);
      check(calls.length===(mode==="no_permission"?1:mode==="photo_error"?2:3));
      check(res.status===(mode==="ok"?200:mode==="no_permission"?403:503));
      check((await res.json()).path===(mode==="ok"?path:undefined));
    }
  }
});
