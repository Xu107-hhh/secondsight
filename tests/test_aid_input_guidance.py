"""Recover conversational input without turning it into product evidence."""
import copy
import json
import unittest

from task_service import TaskService, TaskError
from tests.test_shopping_tasks import Complete, response
from tests.test_task_service import image


class AidInputGuidanceTests(unittest.IsolatedAsyncioTestCase):
    async def test_non_shopping_turns_return_guidance_without_extraction(self):
        cases = [
            ('off_topic', '明天吃什么', '这里可以帮你挑选辅具。你想了解哪类辅具，或者解决什么使用困难？'),
            ('unclear', '这个这个然后那个', '刚才这句话我还没听明白。你想了解这件辅具的哪一点？'),
            ('help', '买辅具为什么没有给来源和依据', '你是在问选购回答的依据。你想核对刚才哪条结论的来源？'),
        ]
        for authored in (False, True):
            for kind, text, answer in cases:
                with self.subTest(authored=authored, kind=kind):
                    complete = Complete(json.dumps(dict(input_kind=kind, answer=answer), ensure_ascii=False))
                    result = await TaskService(complete, model_authored=authored).process_turn(
                        dict(scene='aid', text=text, images=[image()]))
                    self.assertEqual(result['speech'], answer)
                    self.assertEqual(result['meta']['input_kind'], kind)
                    self.assertEqual(result['meta']['llm_calls'], 1)
                    self.assertEqual(result['state']['shopping']['objects'], [])
                    for key in ('evidence', 'missing', 'next_steps', 'warnings', 'changes', 'comparisons'):
                        self.assertEqual(result[key], [])
                    self.assertIn('input_kind', complete.messages[0][0]['content'])

    async def test_guidance_preserves_signed_task_and_next_turn_can_continue(self):
        complete = Complete(
            response(dict(candidate_present=True, identity=dict(model='PAS', origin='user', quote='PAS'),
                          question_attribute='foldable'), answer='PAS标准手柄款资料支持折叠。'),
            json.dumps(dict(input_kind='off_topic', answer='这句话似乎和选购无关。要继续看这根盲杖吗？',
                            shopping_update=dict(category='other', object_action='new', invalid='不能入库'),
                            evidence=[dict(source_id='invented')]), ensure_ascii=False),
            response(dict(question_attribute='foldable'), answer='PAS标准手柄款资料支持折叠。'))
        service = TaskService(complete, model_authored=True)
        first = await service.process_turn(dict(scene='aid', text='PAS盲杖能折叠吗'))
        before = copy.deepcopy(first['state'])
        second = await service.process_turn(dict(scene='aid', state=first['state'], text='中午吃什么', images=[image()]))
        self.assertEqual(second['state'], before)
        self.assertEqual(second['evidence'], [])
        self.assertEqual(second['speech'], second['answer'])
        third = await service.process_turn(dict(scene='aid', state=second['state'], text='刚才那根能折叠吗'))
        self.assertEqual(third['state']['shopping']['objects'][0]['identity']['model'], 'PAS')
        self.assertNotIn('中午吃什么', str(third['state']['history']))

    async def test_relevant_turn_still_requires_valid_product_extraction(self):
        for kind in ('relevant', 'bogus'):
            complete = Complete(response(input_kind=kind, answer='可以折叠。'))
            with self.subTest(kind=kind), self.assertRaises(TaskError):
                await TaskService(complete).process_turn(dict(scene='aid', text='这根盲杖能折叠吗'))

    async def test_actual_service_failure_remains_an_error(self):
        async def unavailable(messages):
            raise RuntimeError('offline')
        with self.assertRaises(TaskError) as caught:
            await TaskService(unavailable).process_turn(dict(scene='aid', text='这个这个那个'))
        self.assertEqual(caught.exception.status_code, 502)

    async def test_guidance_cannot_trigger_product_web_search_from_old_candidate(self):
        from shopping_web import ShoppingWeb
        from tests.test_shopping_web import result
        async def unexpected_search(query):
            self.fail('Guidance must not search for the previous product')
        for kind in ('off_topic', 'unclear', 'help'):
            current = result()
            current['meta']['input_kind'] = kind
            before = copy.deepcopy(current)
            output = await ShoppingWeb(unexpected_search).enhance(
                current, 'turn', '为什么联网功能没有给出来源？')
            self.assertEqual(output, before)
