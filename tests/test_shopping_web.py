import copy
import json
import unittest

from shopping_web import ShoppingWeb, search_query


def result():
    return dict(answer='还需要这款的说明。', speech='还需要这款的说明。', evidence=[],
        next_steps=['展示包装'], missing=['展开长度'], changes=[], warnings=[],
        meta=dict(llm_calls=1), state=dict(domain='aid', answer='还需要这款的说明。',
        history=[dict(role='assistant', text='还需要这款的说明。')], evidence=[],
        selected_source_ids=[], shopping=dict(active=True, entry_mode='product', current_object_id='A',
        objects=[dict(id='A', category='cane', identity=dict(model='Test-42', origin='user'))],
        product_guidance=dict(fields=['extended_length']))))


def provider():
    return dict(output=dict(choices=[dict(message=dict(content=json.dumps(dict(
        model='Test-42', summary='资料列出展开长度120厘米，需确认是当前版本。', citations=[1]), ensure_ascii=False)))],
        search_info=dict(search_results=[dict(index=1, title='Test-42 产品说明', url='https://example.org/Test-42')])))


class WebTests(unittest.IsolatedAsyncioTestCase):
    async def test_preference_and_action_feedback_never_reuses_pending_fields_to_search(self):
        previous=copy.deepcopy(result()['state'])
        for text in ['我更在意轻便，预算20元以内', '不方便拿起来，可以先看资料吗？', '不知道，能换个办法吗？', '我不需要伸缩', '我希望能伸缩，可以记住吗？', '我更在意智能功能，便宜一点可以吗？', '谢谢']:
            self.assertIsNone(search_query(result(),'turn',text,previous),text)

    async def test_naming_a_model_alone_does_not_start_research(self):
        self.assertIsNone(search_query(result(),'turn','这是Test-42',None))
        previous=copy.deepcopy(result()['state'])
        self.assertIsNone(search_query(result(),'turn','这是Test-42',previous))
        self.assertIsNotNone(search_query(result(),'turn','能伸缩吗？',previous))

    async def test_image_reads_and_dialogue_guidance_do_not_search_previous_products(self):
        for meta in ({'aid_image_read': True}, {'input_kind': 'help'}, {'input_kind': 'unclear'}, {'input_kind': 'evidence'}):
            value = result()
            value['meta'].update(meta)
            self.assertIsNone(search_query(value, 'turn', '请查一下图上标出的价格'))

    def test_delivered_price_needs_seller_terms(self):
        self.assertIsNone(search_query(result(), 'turn', '图上写多少钱，加上运费到手多少？'))
        self.assertIsNotNone(search_query(result(), 'turn', '请联网查一下这款公开的价格。'))

    def test_search_preserves_folded_vs_extended_length(self):
        for text, fields in [
                ('请联网查这根折叠后有多长', ['folded_length']),
                ('收纳长度是多少？', ['folded_length']),
                ('请核对收纳长度和展开长度', ['extended_length', 'folded_length']),
                ('展开长度多少？', ['extended_length'])]:
            self.assertEqual(json.loads(search_query(result(), 'turn', text))['attributes'], fields)

    async def test_failed_query_cools_down_without_extra_wait_and_explicit_retry_can_search(self):
        calls=[]
        async def call(query):calls.append(query);raise TimeoutError()
        web=ShoppingWeb(call)
        await web.enhance(result(),'turn','长度多少？')
        out=await web.enhance(result(),'turn','长度多少？')
        self.assertEqual(len(calls),1)
        self.assertEqual(out['meta']['web_search']['status'],'cooldown')
        await web.enhance(result(),'turn','请重新联网查长度多少？')
        self.assertEqual(len(calls),2)

    async def test_unknown_catalogue_model_gets_sources_without_changing_product_truth(self):
        calls=[]
        async def call(query): calls.append(query); return provider()
        original=result(); before=copy.deepcopy(original)
        out=await ShoppingWeb(call).enhance(original, 'turn', '这根长度多少？')
        self.assertEqual(original, before)
        self.assertEqual(len(calls),1)
        self.assertIn('Test-42', calls[0])
        self.assertIn('联网',out['answer'])
        self.assertIn('120厘米',out['speech'])
        self.assertTrue(out['answer'].startswith(original['answer']))
        self.assertEqual(out['evidence'][0]['url'],'https://example.org/Test-42')
        self.assertEqual(out['state']['shopping'],before['state']['shopping'])
        self.assertEqual(out['meta']['llm_calls'],2)
        self.assertIn('未独立',out['evidence'][0]['location'])

    async def test_bad_citation_and_wrong_model_are_not_used(self):
        for model,cites,url in [('Other-42',[1],'https://example.org'),('Test-42',[99],'https://example.org'),
                                ('Test-42',[1],'javascript:alert(1)')]:
            data=provider();data['output']['choices'][0]['message']['content']=json.dumps(dict(model=model,summary='保证适合',citations=cites))
            data['output']['search_info']['search_results'][0]['url']=url
            async def call(query): return data
            out=await ShoppingWeb(call).enhance(result(),'turn','长度多少')
            self.assertEqual(out['evidence'],[])
            self.assertNotIn('保证适合',out['answer'])

    async def test_timeout_keeps_original_task_and_guidance(self):
        async def call(query): raise TimeoutError()
        before=result(); out=await ShoppingWeb(call).enhance(before,'turn','长度多少')
        self.assertEqual(out['state']['shopping'],before['state']['shopping'])
        self.assertEqual(out['next_steps'],before['next_steps'])
        self.assertIn('暂时',out['answer'])

    async def test_public_query_excludes_personal_needs_and_images(self):
        value=result();value['state']['shopping']['needs']=[dict(key='budget',value='手机号13800000000')]
        query=search_query(value,'turn','我的手机号13800000000，长度多少')
        self.assertNotIn('13800000000',query)
        value['state']['shopping']['product_guidance']=None
        self.assertEqual(json.loads(search_query(value,'turn','请联网核对智能功能'))['attributes'],['smart_features'])

    async def test_no_search_for_needs_unknown_identity_other_domains_and_non_turn_actions(self):
        for kind in ['needs','unknown','travel','general','end','evidence']:
            value=result();action='turn'
            if kind=='needs':value['state']['shopping']['entry_mode']='needs'
            elif kind=='unknown':value['state']['shopping']['objects'][0]['identity']=None
            elif kind in ('travel','general'):value['state']['domain']=kind
            else:action=kind
            self.assertIsNone(search_query(value,action,'多长'))

    async def test_cache_reuses_public_lookup_without_an_extra_call(self):
        calls=[]
        async def call(query):calls.append(query);return provider()
        web=ShoppingWeb(call)
        await web.enhance(result(),'turn','多长')
        out=await web.enhance(result(),'turn','多长')
        self.assertEqual(len(calls),1)
        self.assertTrue(out['meta']['web_search']['cached'])
        self.assertEqual(out['meta']['llm_calls'],1)

    async def test_multimodal_provider_response_and_wrong_product_source(self):
        from shopping_web import parse_search
        data=provider()
        message=data['output']['choices'][0]['message']
        message['content']=[dict(text=message['content'])]
        self.assertTrue(parse_search(data, search_query(result(),'turn','多长'))[1])
        data['output']['search_info']['search_results'][0].update(title='Other-99 产品说明',url='https://example.org/Other-99')
        with self.assertRaises(ValueError):parse_search(data,search_query(result(),'turn','多长'))

    async def test_native_request_enables_search_and_source_return(self):
        import httpx
        import server
        from unittest.mock import patch
        requests=[]
        def transport(request):
            requests.append(request)
            return httpx.Response(200,json=provider())
        client=httpx.AsyncClient(transport=httpx.MockTransport(transport))
        with patch.object(server,'PROVIDER','dashscope'),patch.object(server,'API_KEY','test-only'),patch.object(server,'MODEL_OVERRIDE',''),patch.object(server,'TASK_MODEL','qwen3.8-flash'),patch.object(server,'create_inference_client',return_value=client):
            await server.search_product_web(search_query(result(),'turn','长度多少'))
        body=json.loads(requests[0].content)
        self.assertIn('multimodal-generation',str(requests[0].url))
        self.assertTrue(body['parameters']['enable_search'])
        self.assertTrue(body['parameters']['search_options']['enable_source'])
        self.assertIn('Test-42',body['input']['messages'][1]['content'][0]['text'])


class WebEndpointTests(unittest.TestCase):
    def test_web_response_state_is_signed_and_can_be_resubmitted(self):
        from unittest.mock import patch
        from fastapi.testclient import TestClient
        import server
        from tests.test_shopping_tasks import Complete,response
        async def lookup(query):return provider()
        extraction=response(dict(intent='attribute',question_attribute='extended_length',
            identity=dict(model='Test-42',quote='Test-42',origin='user')))
        with patch.object(server,'API_KEY','test-only'),patch.object(server,'rate_ok',return_value=True),patch.object(server.task_service,'complete',Complete(extraction)),patch.object(server,'shopping_web',ShoppingWeb(lookup)):
            r=TestClient(server.app).post('/task/turn',json=dict(scene='aid',text='Test-42这根盲杖展开长度多少？'))
        self.assertEqual(r.status_code,200,r.text)
        data=r.json()
        self.assertEqual(data['meta']['web_search']['status'],'found')
        self.assertTrue(server.task_service._state(data['state']))
        self.assertEqual(data['state']['history'][-1]['text'],data['answer'])
