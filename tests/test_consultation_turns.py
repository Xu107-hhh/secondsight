import json
import unittest
from unittest.mock import AsyncMock

from task_service import TaskService, TaskError
from test_task_service import image


class ConsultationTurnTests(unittest.IsolatedAsyncioTestCase):
    async def test_preferences_get_an_action_and_followups_keep_the_condition(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('unneeded model call')))
        first = await svc.process_turn(dict(scene='aid', text='我想买一根结实的盲杖。'))
        self.assertIn('接头', first['answer'])
        self.assertNotIn('你更在意', first['answer'])
        self.assertEqual((first['state']['shopping']['objects'], first['meta']['llm_calls']), ([], 0))
        self.assertIsNone(first['state']['shopping']['dialogue_pending'])
        brands = await svc.process_turn(dict(scene='aid', text='我说的是，推荐几个不同的盲杖牌子。', state=first['state']))
        self.assertEqual(len(brands['evidence']), 2)
        self.assertIn('耐用', brands['speech'])
        self.assertEqual(brands['state']['shopping']['needs'], first['state']['shopping']['needs'])

    async def test_semantic_turn_has_a_small_contract_and_never_publishes_model_claims(self):
        complete = AsyncMock(return_value=json.dumps(dict(topics=['audio_controls'], needs=[
            dict(key='priority', quote='不用看屏幕就能换章节'), dict(key='budget', quote='三千元')],
            answer='任何机器都防水，3000元就能买到。'), ensure_ascii=False))
        svc = TaskService(complete)
        result = await svc.process_turn(dict(scene='aid', text='我想选个听书机，希望不用看屏幕就能换章节。'))
        prompt = str(complete.await_args.args[0])
        self.assertNotIn('shopping_update', prompt)
        self.assertNotIn('未经核实', result['answer'])
        self.assertNotRegex(result['speech'], '3000|三千|防水|书从哪里')
        self.assertRegex(result['speech'], '键|找书|章节')
        self.assertEqual([n['value'] for n in result['state']['shopping']['needs']], ['不用看屏幕就能换章节'])
        self.assertEqual(result['meta']['llm_calls'], 1)

    async def test_supplier_errors_are_not_replaced_by_apparent_advice(self):
        svc = TaskService(AsyncMock(side_effect=TaskError(429, 'upstream rate limit')))
        with self.assertRaises(TaskError) as caught:
            await svc.process_turn(dict(scene='aid', text='我想选个听书机，希望不用看屏幕就能换章节。'))
        self.assertEqual(caught.exception.status_code, 429)

    async def test_spoken_reference_uses_the_published_order_without_selecting_a_product(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('already listed')))
        listed = await svc.process_turn(dict(scene='aid', text='推荐几个盲杖牌子。'))
        second = await svc.process_turn(dict(scene='aid', state=listed['state'], text='刚才第二个叫什么名字？'))
        self.assertEqual([ref['provider'] for ref in second['evidence']], ['Svarovsky'])
        self.assertNotIn('Ambutech', second['answer'])
        self.assertIn('Or F5 A', second['answer'])
        self.assertEqual(second['state']['shopping']['objects'], [])

    async def test_unfamiliar_request_then_rephrased_task_share_the_small_contract(self):
        svc = TaskService(AsyncMock(side_effect=[
            '{"topics":["cane_pack"],"needs":[{"key":"priority","quote":"嫌占地方"}]}',
            '{"topics":["brand_options"]}']))
        first = await svc.process_turn(dict(scene='aid', text='我正在挑导盲杖，出门老嫌占地方，有什么挑选建议？'))
        self.assertIn('收纳', first['answer'])
        listing = await svc.process_turn(dict(scene='aid', state=first['state'], text='先听几个厂家的名字吧。'))
        self.assertEqual([ref['provider'] for ref in listing['evidence']], ['Ambutech', 'Svarovsky'])
        self.assertEqual(listing['meta']['llm_calls'], 1)

    async def test_asking_for_new_model_after_removing_photo(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('no details for the new item')),
                          read_aid_labels=AsyncMock(return_value='型号是 Snow 12。'))
        read = await svc.process_turn(dict(scene='aid', text='请读一下图上的型号。', images=[image()]))
        new = await svc.process_turn(dict(scene='aid', state=read['state'], text='我把图撤了。现在手上换了一台，看得出它的型号吗？'))
        self.assertIn('型号', new['answer'])
        self.assertRegex(new['answer'], '无法确认|不能确认|还不能确认')
        self.assertNotIn('Snow', new['speech'])
        self.assertEqual(new['evidence'], [])
        self.assertNotIn('aid_image_read', new['state'])
