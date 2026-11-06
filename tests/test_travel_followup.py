"""Short follow-ups reuse only the confirmed topic in the travel scene."""
import json
import unittest

from task_service import TaskService


class TravelFollowupTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.calls = []

        async def complete(messages):
            self.calls.append(messages)
            return json.dumps(dict(answer='这类行程需要单独核对。', domain='travel', goal='核对出行',
                                   facts=[], evidence=[], missing=[], next_steps=[], warnings=[], restrictions=[]))

        self.service = TaskService(complete)

    async def topic(self, mode='rail', service='visual_assistance', operator='CR'):
        return await self.service.process_turn(dict(action='travel_info', travel_info=dict(
            mode=mode, service=service, operator=operator)))

    async def test_material_followup_keeps_topic_without_another_model_call(self):
        first = await self.topic()
        reply = await self.service.process_turn(dict(scene='travel', text='那需要哪些材料？', state=first['state']))
        self.assertEqual(self.calls, [])
        self.assertEqual(reply['travel_info'], first['travel_info'])
        self.assertIn('车票', reply['answer'])
        self.assertNotIn('6小时', reply['answer'])
        self.assertEqual(reply['evidence'], first['evidence'])
        self.assertEqual(reply['next_steps'], first['next_steps'])
        self.assertNotIn('接下来：', reply['speech'])

    async def test_timing_followup_keeps_both_rail_application_windows(self):
        first = await self.topic()
        reply = await self.service.process_turn(dict(scene='travel', text='那什么时候申请？', state=first['state']))
        self.assertEqual(self.calls, [])
        for condition in ('6小时', '不足6小时', '60分钟'):
            self.assertIn(condition, reply['speech'])
        self.assertNotIn('有效车票', reply['answer'])

    async def test_unknown_carrier_followup_cannot_borrow_known_carrier(self):
        first = await self.topic('air', 'guide_dog', None)
        reply = await self.service.process_turn(dict(scene='travel', text='什么时候申请？', state=first['state']))
        self.assertEqual(self.calls, [])
        self.assertEqual(reply['evidence'], [])
        self.assertIn('实际承运', reply['answer'])
        self.assertNotIn('48小时', reply['speech'])

    async def test_new_route_qualifiers_are_interpreted_instead_of_reusing_old_topic(self):
        for question in ('国际航班需要哪些材料？', '换成东航什么时候申请？', '起飞只剩一小时，来得及吗？'):
            with self.subTest(question=question):
                self.calls.clear()
                first = await self.topic('air', 'guide_dog', 'CA')
                reply = await self.service.process_turn(dict(scene='travel', text=question, state=first['state']))
                self.assertEqual(len(self.calls), 1)
                self.assertNotIn('travel_info', reply)


if __name__ == '__main__':
    unittest.main()
