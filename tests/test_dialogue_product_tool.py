"""The dialogue tool verifies material without starting a second intake dialogue."""
import json
import time
import unittest

from task_service import TaskService, TaskTurnRequest
from test_generic_shopping_tasks import Complete


class ProductToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_auxiliary_product_query_shape_cannot_raise_unhandled_error(self):
        for query in ('material', dict(category='盲杖', attributes=['material'], intent='attribute')):
            with self.subTest(query=query):
                complete = Complete(json.dumps(dict(shopping_update=dict(category='cane', candidate_present=True,
                    identity=dict(model='PAS', origin='user', quote='PAS'), question_attribute='material'))))
                service = TaskService(complete)
                result = await service._verify_dialogue_product(TaskTurnRequest(scene='aid', text='PAS是什么材质？'),
                    service._state(None), dict(product_query=query,
                    object_ref=dict(model='PAS', quote='PAS', attribution='user')), time.monotonic())
                self.assertIn('铝', result['answer'])

    async def tool(self, text, extraction, attributes):
        complete = Complete(json.dumps(dict(shopping_update=extraction), ensure_ascii=False))
        service = TaskService(complete)
        state = service._state(None)
        request = TaskTurnRequest(scene='aid', text=text, dialogue_version=1)
        result = await service._verify_dialogue_product(request, state, dict(
            goal='核对当前商品材质', question=text, facts=[], history=[],
            product_query=dict(attributes=attributes, intent='attribute')), time.monotonic())
        return result, complete

    async def test_known_model_keeps_manufacturer_evidence_without_intake_question(self):
        result, complete = await self.tool('这根盲杖型号是PAS，是什么材质？', dict(
            category='cane', candidate_present=True, identity=dict(model='PAS', origin='user', quote='型号是PAS')),
            ['material'])
        self.assertIn('铝', result['answer'])
        self.assertIn('aid-ambutech-pas', [entry['source_id'] for entry in result['evidence']])
        self.assertNotIn('主要需要', result['answer'])
        self.assertNotIn('路面', result['answer'])
        self.assertEqual(len(complete.messages), 1)

    async def test_optional_null_and_seller_text_identity_remain_attributed(self):
        result, _ = await self.tool('卖家说型号是Cane-X，材质是塑料。能确认吗？', dict(
            category='cane', candidate_present=True, object_quote=None, correction_quote=None,
            question_attributes=None, identity=dict(model='Cane-X', origin='seller_text', quote='型号是Cane-X'),
            details=[dict(attribute='material', value='塑料', quote='卖家说型号是Cane-X，材质是塑料。', origin='seller_text')]), ['material'])
        self.assertEqual(result['evidence'], [])
        self.assertIn('塑料', result['answer'])
        self.assertIn('卖家', result['answer'])
        self.assertNotIn('厂家证实', result['answer'])
        self.assertNotIn('主要需要', result['answer'])
