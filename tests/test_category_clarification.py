import unittest
from unittest.mock import AsyncMock

from task_service import TaskService
import shopping_service as shopping


class CategoryClarificationTests(unittest.IsolatedAsyncioTestCase):
    async def test_unknown_item_keeps_only_the_budget_then_accepts_the_name(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('unexpected extraction')))
        for opening in ('我有两百元预算，想买一个行账。', '想买一个行账，预算是两百元。'):
            first = await svc.process_turn(dict(scene='aid', text=opening))
            self.assertEqual(first['answer'].count('？'), 1)
            self.assertRegex(first['answer'], '名字|叫什么')
            self.assertNotRegex(first['answer'], '困难|用途|行账')
            s = first['state']['shopping']
            self.assertEqual([(n['key'], n['value']) for n in s['needs']], [('budget', '两百元')])
            self.assertEqual((s['category'], s['objects']), ('unknown', []))
            for correction in ('是盲杖', '我说的是盲杖。', '盲杖'):
                reply = await svc.process_turn(dict(scene='aid', text=correction, state=first['state']))
                self.assertIn('两百元', reply['answer'])
                self.assertIn('盲杖', reply['answer'])
                self.assertNotIn('行账', reply['answer'])
                now = reply['state']['shopping']
                self.assertEqual((now['category'], now['needs'], now['objects']), ('cane', s['needs'], []))
                self.assertIn(correction, [m['text'] for m in reply['state']['history']])
                self.assertEqual(reply['meta']['llm_calls'], 0)
            brands = await svc.process_turn(dict(scene='aid', text='推荐几个牌子', state=reply['state']))
            self.assertIn('Ambutech', brands['answer'])
        svc.complete.assert_not_awaited()

    async def test_no_budget_and_unlisted_confirmed_name(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('unexpected extraction')))
        first = await svc.process_turn(dict(scene='aid', text='想买一个行账。'))
        other = await svc.process_turn(dict(scene='aid', text='我指的是助行器。', state=first['state']))
        self.assertIn('助行器', other['answer'])
        self.assertNotRegex(other['answer'], '叫什么|预算|行账')
        self.assertEqual(other['state']['shopping']['category'], 'other_aid')
        self.assertFalse(other['state']['shopping']['objects'])

    async def test_budget_supplement_and_an_already_clear_opening(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('unexpected extraction')))
        first = await svc.process_turn(dict(scene='aid', text='我想买一个行账。'))
        budget = await svc.process_turn(dict(scene='aid', text='预算两百元。', state=first['state']))
        out = await svc.process_turn(dict(scene='aid', text='是盲杖', state=budget['state']))
        self.assertIn('两百元', out['answer'])
        clear = await svc.process_turn(dict(scene='aid', text='我有两百元预算，想买一根盲杖。'))
        self.assertEqual(clear['state']['shopping']['category'], 'cane')
        self.assertNotIn('叫什么', clear['answer'])

    async def test_old_unconfirmed_purchase_goal_is_replaced_without_dropping_other_needs(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('unexpected extraction')))
        opening = '我有两百元预算，想买一个行账。'
        s = svc._state(None)
        old = shopping.ShoppingUpdate(category='unknown', candidate_present=False, needs=[
            shopping.Need(key='budget', value='两百元', quote='我有两百元预算'),
            shopping.Need(key='goal', value='想买一个行账', quote='想买一个行账'),
            shopping.Need(key='usage', value='通勤', quote='平时通勤')])
        c = shopping.apply_update(s['shopping'], old, 1)
        c.update(entry_mode='needs', dialogue_enabled=True, dialogue_pending='generic.task')
        s.update(domain='aid', category='unknown', revision=1, shopping=c, history=[
            dict(role='user', text=opening, domain='aid')])
        out = await svc.process_turn(dict(scene='aid', state=svc._sign(s), text='我说的是盲杖。'))
        self.assertEqual([n['value'] for n in out['state']['shopping']['needs']], ['两百元', '通勤'])

    def test_specific_products_and_mixed_questions_stay_on_the_evidence_path(self):
        c = shopping.empty_shopping()
        for text in ('我想买一台Snow 12，预算两千元。', '我想买一个可以朗读的设备。',
                     '我有两百元预算，想买一根盲杖，哪款能承重？', '我想买盲杖还是听书机？'):
            self.assertIsNone(shopping.category_clarification(text, c, 1), text)
        c['objects'] = [dict(id='A')]
        self.assertIsNone(shopping.category_clarification('是盲杖', c, 2, '我想买一个行账。'))
