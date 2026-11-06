"""An aid recommendation must not bypass retrieval because no model is chosen."""
import copy
import json
import time
import unittest
from shopping_web import ShoppingWeb, search_query, parse_search
from task_service import TaskService
from test_shopping_tasks import Complete, response

QUESTION='我想要轻巧一点的盲杖，同时还必须要结实。请问哪种材质比较符合我的需求？给我推荐几个品牌。'


def consultation():
    return dict(answer='推荐没有查证的虚构品牌。',speech='推荐没有查证的虚构品牌。',evidence=[],missing=[],next_steps=[],warnings=[],
        meta=dict(llm_calls=1,model_authored=True),state=dict(domain='aid',category='cane',answer='推荐没有查证的虚构品牌。',
            evidence=[],selected_source_ids=[],history=[dict(role='assistant',text='推荐没有查证的虚构品牌。')],
            shopping=dict(active=True,category='cane',entry_mode='needs',current_object_id=None,objects=[],
                needs=[],action_constraints=[],clarifications=[],dialogue_pending='cane.handling',dialogue_asked=['cane.handling'])))


def retrieved():
    return dict(output=dict(choices=[dict(message=dict(content=json.dumps(dict(model='盲杖',
        summary='检索资料中Ambutech列有石墨复合结构盲杖，但实际重量和耐久仍需按具体型号核对，不能保证适合。',
        citations=[1],candidates=[dict(name='Ambutech',citations=[1])]),ensure_ascii=False)))],
        search_info=dict(search_results=[dict(index=1,title='Ambutech Graphite Mobility Cane',url='https://ambutech.com/products/graphite-cane')])) )


class RecommendationWebTests(unittest.IsolatedAsyncioTestCase):
    def test_needs_recommendation_searches_category_without_a_model(self):
        query=search_query(consultation(),'turn',QUESTION)
        self.assertIsNotNone(query)
        data=json.loads(query)
        self.assertEqual(data['kind'],'recommendation')
        self.assertEqual(data['model'],'盲杖')
        self.assertEqual(set(data['objectives']),{'lightweight','durability'})

    def test_query_does_not_export_raw_personal_history(self):
        value=consultation();value['state']['shopping']['needs']=[dict(key='usage',value='住址和手机号13800000000')]
        query=search_query(value,'turn',QUESTION+'我的手机号13800000000')
        self.assertIsNotNone(query)
        self.assertNotIn('13800000000',query)

    def test_ordinary_preference_or_declined_recommendation_does_not_search(self):
        for text in ['我更在意轻便和结实','不需要推荐品牌，先记下需求','谢谢','先不买了']:
            value=consultation();value['answer']=value['speech']='已记下。'
            self.assertIsNone(search_query(value,'turn',text),text)

    async def test_required_search_failure_cannot_keep_unverified_brands(self):
        async def lookup(query):raise TimeoutError()
        original=consultation()
        out=await ShoppingWeb(lookup).enhance(original,'turn',QUESTION)
        self.assertNotIn('虚构品牌',out['answer'])
        self.assertIn('联网',out['answer'])
        self.assertEqual(out['answer'],out['speech'])
        self.assertIsNone(out['state']['shopping']['dialogue_pending'])
        self.assertEqual(original['answer'],'推荐没有查证的虚构品牌。')

    async def test_required_search_cooldown_and_deadline_also_suppress_recommendations(self):
        async def lookup(query):raise TimeoutError()
        web=ShoppingWeb(lookup)
        await web.enhance(consultation(),'turn',QUESTION)
        for out in [await web.enhance(consultation(),'turn',QUESTION),
                    await web.enhance(consultation(),'turn',QUESTION,deadline=time.monotonic()-1)]:
            self.assertNotIn('虚构品牌',out['answer'])
            self.assertIn('联网',out['answer'])

    async def test_recommendation_returns_retrieved_sources_and_personalized_answer(self):
        answer='检索资料中Ambutech有石墨复合结构盲杖，可作为轻便需求的候选；实际重量和耐久尚未确认，不能保证适合你。'
        service=TaskService(Complete(json.dumps(dict(answer=answer,recommended_brands=['Ambutech']),ensure_ascii=False)),model_authored=True)
        async def lookup(query):return retrieved()
        out=await ShoppingWeb(lookup,compose=service.compose_web_reply).enhance(consultation(),'turn',QUESTION)
        self.assertEqual(out['meta']['web_search']['status'],'found')
        self.assertEqual(out['answer'],answer)
        self.assertEqual(out['evidence'][0]['url'],'https://ambutech.com/products/graphite-cane')
        self.assertNotIn('Ambutech',json.dumps(out['state']['shopping'],ensure_ascii=False))

    async def test_valid_uncertainty_and_missing_optional_brand_metadata_do_not_hide_sources(self):
        answer='检索资料中Ambutech有复合结构款，可作为候选；缺乏独立耐久测试，实际使用表现无法保证。'
        service=TaskService(Complete(json.dumps(dict(answer=answer),ensure_ascii=False)),model_authored=True)
        async def lookup(query):return retrieved()
        out=await ShoppingWeb(lookup,compose=service.compose_web_reply).enhance(consultation(),'turn',QUESTION)
        self.assertEqual(out['meta']['web_search']['status'],'found')
        self.assertEqual(out['answer'],answer)

    async def test_invalid_synthesis_cannot_restore_unverified_recommendation(self):
        async def lookup(query):return retrieved()
        async def invalid(*args):raise ValueError('synthesis failed')
        out=await ShoppingWeb(lookup,compose=invalid).enhance(consultation(),'turn',QUESTION)
        self.assertNotIn('虚构品牌',out['answer'])
        self.assertEqual(out['meta']['web_search']['status'],'synthesis_failed')
        self.assertEqual(out['evidence'][0]['url'],'https://ambutech.com/products/graphite-cane')
        self.assertIn('已联网',out['answer'])

    def test_brand_must_be_identified_by_its_actual_cited_source(self):
        data=retrieved()
        record=json.loads(data['output']['choices'][0]['message']['content'])
        record['candidates']=[dict(name='InventedBrand',citations=[1])]
        data['output']['choices'][0]['message']['content']=json.dumps(record)
        query=json.dumps(dict(kind='recommendation',model='盲杖',category='cane',attributes=['brands']))
        with self.assertRaises(ValueError):parse_search(data,query)

    async def test_look_route_does_not_bypass_required_recommendation_search(self):
        value=consultation();value['meta'].pop('model_authored')
        value['state']['shopping']['active']=False
        async def lookup(query):raise TimeoutError()
        out=await ShoppingWeb(lookup).enhance(value,'turn',QUESTION)
        self.assertNotIn('虚构品牌',out['answer'])
        self.assertIn('联网',out['answer'])

    async def test_native_recommendation_search_requests_brands_and_traceable_sources(self):
        import httpx
        import server
        from unittest.mock import patch
        bodies=[]
        def transport(request):
            bodies.append(json.loads(request.content))
            return httpx.Response(200,json=retrieved())
        client=httpx.AsyncClient(transport=httpx.MockTransport(transport))
        with patch.object(server,'PROVIDER','dashscope'),patch.object(server,'API_KEY','test-only'),patch.object(server,'MODEL_OVERRIDE',''),patch.object(server,'TASK_MODEL','qwen3.8-flash'),patch.object(server,'create_inference_client',return_value=client):
            await server.search_product_web(search_query(consultation(),'turn',QUESTION))
        body=bodies[0]
        self.assertTrue(body['parameters']['search_options']['forced_search'])
        prompts=str(body['input']['messages'])
        self.assertIn('candidates',prompts)
        self.assertIn('品牌',prompts)
        self.assertIn('轻便',prompts)

    async def test_unretrieved_brand_in_synthesis_is_rejected(self):
        service=TaskService(Complete(json.dumps(dict(answer='检索资料支持推荐InventedBrand，但实际适用性未确认。',
            recommended_brands=['InventedBrand']),ensure_ascii=False)),model_authored=True)
        async def lookup(query):return retrieved()
        out=await ShoppingWeb(lookup,compose=service.compose_web_reply).enhance(consultation(),'turn',QUESTION)
        self.assertNotIn('InventedBrand',out['answer'])
        self.assertEqual(out['meta']['web_search']['status'],'synthesis_failed')

    def test_choose_for_me_and_material_advice_also_require_search(self):
        value=consultation();value['answer']='建议选碳纤维盲杖，比铝合金更轻更结实。'
        self.assertIsNotNone(search_query(value,'turn','我想买一根轻便又结实的盲杖，帮我挑挑'))

    def test_semantic_recommendation_flag_is_not_limited_to_trigger_words(self):
        value=consultation();value['answer']='这件会更接近你的需要。'
        value['meta']['recommendation_required']=True
        self.assertIsNotNone(search_query(value,'turn','你觉得呢'))

    async def test_primary_semantic_flag_reaches_web_routing(self):
        complete=Complete(response(dict(category='cane',entry_mode='needs',candidate_present=False),
            answer='我会按你的使用条件查找可比较的资料。',recommendation_required=True))
        out=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='我想买一根盲杖，帮我挑挑'))
        self.assertTrue(out['meta']['recommendation_required'])
        self.assertIsNotNone(search_query(out,'turn','你觉得呢'))

    async def test_omitted_chinese_brand_cannot_escape_candidate_list(self):
        answer='检索资料中Ambutech可作候选，我还建议选择爱视力品牌；实际适用性尚未确认。'
        service=TaskService(Complete(json.dumps(dict(answer=answer,recommended_brands=['Ambutech']),ensure_ascii=False)),model_authored=True)
        async def lookup(query):return retrieved()
        out=await ShoppingWeb(lookup,compose=service.compose_web_reply).enhance(consultation(),'turn',QUESTION)
        self.assertNotIn('爱视力',out['answer'])
        self.assertEqual(out['meta']['web_search']['status'],'synthesis_failed')

    def test_help_assessment_does_not_search_old_aid_context(self):
        value=consultation();value['meta']['input_kind']='help'
        self.assertIsNone(search_query(value,'turn','为什么推荐没有来源'))

    async def test_invalid_native_citations_use_actual_registered_pages(self):
        import httpx
        import server
        from unittest.mock import patch
        pages=[dict(index=1,title='Ambutech Graphite Mobility Cane',url='https://ambutech.com/products/graphite-cane',
            text='Ambutech graphite cane. Manufacturer describes lightweight composite construction. No measured durability result.')]
        async def read(category):return pages
        count=0
        def transport(request):
            nonlocal count
            count+=1
            data=retrieved()
            if count==1:data['output']['search_info']['search_results']=[]
            return httpx.Response(200,json=data)
        client=httpx.AsyncClient(transport=httpx.MockTransport(transport))
        with patch.object(server,'PROVIDER','dashscope'),patch.object(server,'API_KEY','test-only'),patch.object(server,'MODEL_OVERRIDE',''),patch.object(server,'TASK_MODEL','qwen3.8-flash'),patch.object(server.app.state,'model_client',client,create=True),patch.object(server,'read_registered_aid_pages',side_effect=read,create=True):
            data=await server.search_product_web(search_query(consultation(),'turn',QUESTION))
        await client.aclose()
        summary,evidence=parse_search(data,search_query(consultation(),'turn',QUESTION))
        self.assertIn('Ambutech',summary)
        self.assertEqual(evidence[0]['url'],pages[0]['url'])
        self.assertEqual(data['output']['search_info']['retrieval_method'],'live_registered_pages')

    async def test_registered_page_reading_is_bounded_and_never_sends_model_credentials(self):
        import httpx
        import server
        from unittest.mock import patch
        requests=[]
        def transport(request):
            requests.append(request)
            return httpx.Response(200,headers={'content-type':'text/html'},text=(
                '<title>Ambutech product</title><script>hidden script text</script><nav>hidden navigation</nav>'
                '<main>'+('Manufacturer product information. '*12)+'</main><svg><title>Visa payment icon</title></svg>'))
        sources=dict(ok=dict(domain='aid',category='cane',url='https://ambutech.com/products/test'),
            blocked=dict(domain='aid',category='cane',url='http://127.0.0.1/private'))
        async with httpx.AsyncClient(transport=httpx.MockTransport(transport)) as client:
            with patch.object(server.task_service,'sources',sources):
                pages=await server.read_registered_aid_pages('cane',client=client)
        self.assertEqual(len(pages),1)
        self.assertEqual(pages[0]['url'],'https://ambutech.com/products/test')
        self.assertEqual(pages[0]['title'],'Ambutech product')
        self.assertNotIn('hidden',pages[0]['text'])
        self.assertTrue(all('authorization' not in request.headers for request in requests))
