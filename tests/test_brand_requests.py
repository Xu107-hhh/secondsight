import unittest

from task_service import TaskService
from test_shopping_tasks import Complete, response
from test_task_service import image


class BrandRequestTests(unittest.IsolatedAsyncioTestCase):
    async def test_brand_request_overrides_sturdy_question_and_spoken_correction(self):
        svc = TaskService(Complete(response(dict(candidate_present=False, needs=[
            dict(key='priority', value='结实一点儿', quote='结实一点儿')]))))
        first = await svc.process_turn(dict(scene='aid', text='我想要结实一点儿的导盲杖。'))
        for question in ('我说的是，我想要你推荐几个不同的盲杖牌子。', '那你推荐什么牌子？'):
            result = await svc.process_turn(dict(scene='aid', text=question, state=first['state']))
            self.assertEqual(result['meta']['llm_calls'], 0)
            self.assertIn('Ambutech', result['speech'])
            self.assertIn('Svarovsky', result['speech'])
            self.assertIn('耐用', result['speech'])
            self.assertNotRegex(result['speech'], '你更在意|你想更正|[？?]')
            self.assertEqual(result['state']['shopping']['objects'], [])
            self.assertEqual(result['state']['shopping']['needs'], first['state']['shopping']['needs'])
            self.assertIsNone(result['state']['shopping']['dialogue_pending'])
            self.assertEqual(len({r['provider'] for r in result['evidence']}), 2)
            basis = await svc.process_turn(dict(scene='aid', state=result['state'], text='刚才的依据在哪？'))
            self.assertEqual(basis['evidence'], result['evidence'])
            first = result
        compare = await svc.process_turn(dict(scene='aid', text='那这两家哪个更结实？', state=first['state']))
        self.assertIn('耐用', compare['answer'])
        self.assertNotIn('你更在意', compare['answer'])
        extra = await svc.process_turn(dict(scene='aid', text='那还有别的牌子吗？', state=first['state']))
        self.assertIn('其他', extra['answer'])
        self.assertNotIn('可以先比较', extra['answer'])

    async def test_recommend_and_preference_together_no_model_or_fake_candidate(self):
        svc = TaskService(Complete(response(dict(category='cane', candidate_present=False))))
        result = await svc.process_turn(dict(scene='aid', text='想买根结实的导盲杖，能推荐几个牌子吗？'))
        self.assertEqual({r['provider'] for r in result['evidence']}, {'Ambutech', 'Svarovsky'})
        self.assertIn('耐用', result['speech'])
        self.assertEqual(result['state']['shopping']['objects'], [])
        self.assertEqual(result['state']['history'][-1]['text'], result['answer'])

    async def test_manufacturer_list_sources_remain_available_after_camera_frame_changes(self):
        svc = TaskService(Complete())
        result = await svc.process_turn(dict(scene='aid', text='可以推荐几个盲杖品牌吗？', images=[image()]))
        basis = await svc.process_turn(dict(scene='aid', text='刚才的依据在哪？', state=result['state'], images=[]))
        self.assertEqual(basis['evidence'], result['evidence'])
        self.assertIn('厂家', basis['answer'])

    async def test_restricted_request_does_not_promise_local_supply_or_budget(self):
        result = await TaskService(Complete(response({}))).process_turn(dict(
            scene='aid', text='给我推荐几个国产的盲杖品牌，预算一百元。'))
        self.assertIn('国产', result['answer'])
        self.assertNotIn('Ambutech', result['answer'])
        self.assertEqual(result['evidence'], [])

    async def test_identification_negation_and_other_categories_do_not_get_cane_examples(self):
        for text in ('这根盲杖是什么牌子？', '先别推荐品牌，我想知道这根盲杖的长度。',
                     '卖家推荐的这个盲杖是什么牌子？', '推荐几个听书机牌子。'):
            with self.subTest(text=text):
                resp = await TaskService(Complete(response(dict(candidate_present=False)))).process_turn(
                    dict(scene='aid', text=text))
                self.assertNotIn('Svarovsky', resp['answer'])

    async def test_active_cane_context_does_not_relabel_an_unrelated_or_visual_question(self):
        svc = TaskService(Complete(response({}), response({}), response({})))
        start = await svc.process_turn(dict(scene='aid', text='推荐几个盲杖牌子'))
        for text in ('推荐几个手机品牌', '图里有哪几个盲杖品牌？', '卖家推荐了几个盲杖品牌，这根是什么牌子？'):
            with self.subTest(text=text):
                reply = await svc.process_turn(dict(scene='aid', text=text, state=start['state']))
                self.assertNotIn('Svarovsky', reply['answer'])

