"""A desired feature is a personal criterion until there is a product to verify."""
import unittest

from task_service import TaskService
from shopping_service import reading_goal_update
from test_shopping_tasks import Complete, response


class AidNeedsOpeningTests(unittest.IsolatedAsyncioTestCase):
    async def test_no_candidate_preferences_do_not_run_product_verification(self):
        for text, quote, field in [
            ('我想选一台电子助视器，我平时在家看纸质书看累了想听它读。','在家看纸质书看累了想听它读','reading_activation'),
            ('我想找个助视器，晚上坐在桌边看报，也想让它朗读。','晚上坐在桌边看报，也想让它朗读','screen_size'),
            ('我一直想挑个助视器。这阵子在家看纸质书看累了想听它读。','在家看纸质书看累了想听它读','reading_activation'),
        ]:
            with self.subTest(text=text):
                fields = dict(entry_mode='needs', category='magnifier', candidate_present=False, intent='consult',
                              question_attributes=[field], needs=[dict(key='usage',value=quote,quote=quote)])
                # A model can incorrectly propose an unrelated catalogue or invented citation.
                svc = TaskService(Complete(response(fields, evidence=[dict(source_id='unregistered')],
                                                     answer='这款已开通朗读，保证可以读。')))
                result = await svc.process_turn(dict(scene='aid', text=text))
                self.assertIn('把纸上的字读出声', result['speech'])
                self.assertEqual(result['meta']['llm_calls'], int(text.startswith('我一直')))
                if '看累' in text:
                    self.assertIn('累了再听', result['speech'])
                self.assertIn(quote,[n['value'] for n in result['state']['shopping']['needs']])
                self.assertFalse(result['state']['shopping']['objects'])
                self.assertEqual((result['evidence'], result['warnings']), ([], []))
                self.assertNotRegex(result['speech'],r'行程|引用|保证|已开通|最希望.*完成什么|你最常想看清什么')
                self.assertNotIn('？', result['speech'])
                for budget in ('我的预算是两千元以内，还没有选好型号。','没选具体型号，我最多花2000元。'):
                    reply = await svc.process_turn(dict(scene='aid',text=budget,state=result['state']))
                    shopping=reply['state']['shopping']
                    self.assertFalse(shopping['objects'])
                    self.assertEqual(shopping['clarifications'], result['state']['shopping']['clarifications'])
                    self.assertIsNone(shopping['dialogue_pending'])
                    self.assertIn(quote,[n['value'] for n in shopping['needs']])
                    self.assertRegex(next(n['value'] for n in shopping['needs'] if n['key']=='budget'),r'两千元以内|最多花2000元')
                    self.assertIn(budget,[m['text'] for m in reply['state']['history'] if m['role']=='user'])
                    self.assertEqual(reply['meta']['llm_calls'],0)
                    self.assertNotRegex(reply['speech'],r'行程|引用|路面|想了解哪|以前试过')
                    self.assertEqual(reply['evidence'],[])

    def test_mixed_opening_is_not_reduced_to_one_goal(self):
        for text in ('我想买助视器，我平时读纸书，想听朗读，预算1500元。',
                     '我想买助视器，我看纸书想听朗读，这个套餐已经开通吗？',
                     '我想买助视器，我在家看纸书，不需要朗读。'):
            self.assertIsNone(reading_goal_update(text, {}))

    async def test_actual_candidate_still_requires_matching_evidence(self):
        data = response(dict(category='magnifier',entry_mode='product',candidate_present=True,question_attribute='screen_size',
                             identity=dict(origin='user',model='X-123',quote='X-123')),
                        answer='厂家保证160英寸。',evidence=[dict(source_id='unregistered')])
        result=await TaskService(Complete(data)).process_turn(dict(scene='aid',text='这款X-123的屏幕多大？'))
        self.assertTrue(result['state']['shopping']['objects'])
        self.assertEqual(result['evidence'],[])
        self.assertNotIn('160英寸',result['speech'])
