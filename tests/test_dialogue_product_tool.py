"""The dialogue tool verifies material without starting a second intake dialogue."""
import json
import base64
import io
import time
import unittest

from task_service import TaskService, TaskTurnRequest
from test_generic_shopping_tasks import Complete
import shopping_service as shopping
from PIL import Image


class ProductToolTests(unittest.IsolatedAsyncioTestCase):
    async def test_replaced_image_claims_are_removed_before_extraction_prompt(self):
        old = [dict(id='same-photo', digest='old-content', label='旧的合成图')]
        state_service = TaskService(Complete(json.dumps(dict(shopping_update=dict(
            category='cane', candidate_present=True, question_attribute='weight')))))
        state = state_service._state(None)
        state['shopping'] = shopping.apply_update(shopping.empty_shopping(), shopping.ShoppingUpdate(
            category='cane', candidate_present=True, identity=dict(model='Synthetic-X', origin='user', quote='Synthetic-X'),
            details=[dict(attribute='weight', value='260克', quote='260克', origin='user_image', image_id='same-photo')]),
            1, image_refs=old)
        state['shopping'] = shopping.refresh_images(state['shopping'], old)
        image = io.BytesIO()
        Image.new('RGB', (24, 24), 'white').save(image, format='PNG')
        request = TaskTurnRequest(scene='aid', text='请读这张新说明的重量。', images=[dict(id='same-photo',
            data_url='data:image/png;base64,' + base64.b64encode(image.getvalue()).decode())])
        await state_service._verify_dialogue_product(request, state, dict(product_query=dict(attributes=['weight'])), time.monotonic())
        context = json.loads(state_service.complete.messages[0][1]['content'][0]['text'])
        self.assertEqual(context['shopping_context']['objects'][0]['details'], [])

    async def test_optional_hints_do_not_override_valid_tool_attributes(self):
        result, _ = await self.tool('卖家说型号是Cane-X，材质是塑料。能确认吗？', dict(
            category='cane', candidate_present=True, question_attribute='material',
            identity=dict(model='Cane-X', origin='seller_text', quote='型号是Cane-X', version=None, image_id=None),
            details=[dict(attribute='material', value='塑料', quote='卖家说型号是Cane-X，材质是塑料。', origin='seller_text', image_id=None)]),
            ['product_material_description'])
        self.assertEqual(result['evidence'], [])
        self.assertIn('塑料', result['answer'])
        self.assertIn('卖家', result['answer'])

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
