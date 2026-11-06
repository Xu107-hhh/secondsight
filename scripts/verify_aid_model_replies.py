"""Synthetic paired text trials; not a full speech latency or accuracy evaluation."""
import asyncio,json,sys,time,statistics
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT))
import httpx
from task_service import TaskService
CASES=[('needs','我想买听书机，还没有具体商品。我的书是电脑里的MP3文件，习惯实体按键。'),
       ('product','我想买这根盲杖，型号是Test-Cane，预算20元以内，要求展开一米以上。这个符合要求吗？'),
       ('limit','我想买盲杖，但现在不能移动镜头，也不能拿起商品。先用文字资料帮我了解。')]
async def main():
 rows=[];out=ROOT/'outputs/verification/model-authored-benchmark-rerun.json'
 async with httpx.AsyncClient(timeout=55,trust_env=False) as client:
  for repeat in range(2):
   for name,text in CASES:
    for enabled in ([False,True] if repeat==0 else [True,False]):
     row=dict(name=name,repeat=repeat,authored=enabled);captures=[]
     async def complete(messages):
      t=time.monotonic();res=await client.post('http://127.0.0.1:7893/llm',json=dict(model='qwen3.8-flash',messages=messages,enable_thinking=False,temperature=0.2,max_tokens=4096,response_format={'type':'json_object'}));res.raise_for_status()
      data=res.json();raw=data['choices'][0]['message']['content'];captures.append(dict(system_chars=len(messages[0]['content']),input_chars=len(json.dumps(messages,ensure_ascii=False)),elapsed_ms=round((time.monotonic()-t)*1000),output_chars=len(raw),usage=data.get('usage'),raw=raw));return raw
     start=time.monotonic()
     try:
      result=await TaskService(complete,timeout=45,model_authored=enabled).process_turn(dict(scene='aid',text=text))
      row.update(ok=True,answer=result['answer'],shopping=result['state']['shopping'],meta=result['meta'])
     except Exception as e:row.update(ok=False,error=type(e).__name__+str(e))
     row.update(elapsed_ms=round((time.monotonic()-start)*1000),calls=captures);rows.append(row)
     out.write_text(json.dumps(rows,ensure_ascii=False,indent=2));print(name,enabled,row['ok'],row['elapsed_ms'],flush=True)
asyncio.run(main())
