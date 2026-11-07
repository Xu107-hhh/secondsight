"""Prompt scope and deterministic evidence checks using synthetic text/images only."""
import base64
import io
import json
import unittest

from PIL import Image

from task_service import TaskService
from test_generic_shopping_tasks import Complete, extracted


def photo():
    output = io.BytesIO()
    Image.new('RGB', (32, 32), 'white').save(output, format='PNG')
    return dict(id='photo-1', label='合成图片', data_url='data:image/png;base64,' +
                base64.b64encode(output.getvalue()).decode())


def prompt_context(complete):
    if len(complete.messages) != 1:
        raise AssertionError('Expected one extraction call')
    return json.loads(complete.messages[0][1]['content'][0]['text'])


class AidPromptScopeTests(unittest.IsolatedAsyncioTestCase):
    async def test_unnamed_product_does_not_receive_model_manuals(self):
        text = '卖家只说这台助视器很省电，开着补光用多久有依据吗？'
        complete = Complete(extracted('magnifier', candidate_present=True, intent='attribute',
            question_attribute='battery_life'))
        await TaskService(complete).process_turn(dict(scene='aid', text=text))
        self.assertFalse(any(s['model'] for s in prompt_context(complete)['sources']))

    async def test_cane_extraction_omits_source_text_but_keeps_input_and_rebuilds_catalogue_evidence(self):
        text = '这根是Ambutech PAS，材料是什么？我希望握柄不含乳胶。'
        image = photo()
        complete = Complete(extracted('cane', entry_mode='product', candidate_present=True,
            intent='attribute', question_attribute='material',
            identity=dict(model='Ambutech PAS', origin='user', quote='Ambutech PAS'),
            needs=[dict(key='priority', value='不含乳胶', quote='我希望握柄不含乳胶')]))
        service = TaskService(complete, enable_sku_recheck=False)
        result = await service.process_turn(dict(scene='aid', text=text, images=[image]))

        context = prompt_context(complete)
        self.assertEqual(context['sources'], [])
        self.assertEqual(context['task'], text)
        self.assertIn('shopping_context', context)
        self.assertEqual(context['images'][0]['id'], image['id'])
        self.assertEqual(complete.messages[0][1]['content'][-1]['image_url']['url'], image['data_url'])
        self.assertTrue(any(need['value'] == '不含乳胶' for need in result['state']['shopping']['needs']))
        self.assertIn('铝制', result['answer'])
        self.assertIn('aid-ambutech-pas', [item['source_id'] for item in result['evidence']])
        for item in result['evidence']:
            self.assertIn(item['quote'], service.sources[item['source_id']]['text'])

    async def test_unknown_cane_model_cannot_borrow_known_catalogue_evidence(self):
        text = '这根盲杖型号是Cane-X，材料是什么？'
        complete = Complete(extracted('cane', entry_mode='product', candidate_present=True,
            intent='attribute', question_attribute='material',
            identity=dict(model='Cane-X', origin='user', quote='型号是Cane-X')))
        result = await TaskService(complete, enable_sku_recheck=False).process_turn(
            dict(scene='aid', text=text, images=[photo()]))

        self.assertEqual(prompt_context(complete)['sources'], [])
        self.assertEqual(result['evidence'], [])
        self.assertNotIn('铝制杖身', result['answer'])
        self.assertNotIn('PAS', result['answer'])
        self.assertEqual(result['state']['shopping']['objects'][0]['identity']['model'], 'Cane-X')

    async def test_magnifier_keeps_its_registered_sources_for_model_verification(self):
        text = '这台助视器是Luna 6，请核对屏幕尺寸。'
        complete = Complete(extracted('magnifier', entry_mode='product', candidate_present=True,
            intent='attribute', question_attribute='screen_size',
            identity=dict(model='Luna 6', origin='user', quote='Luna 6'),
            legacy=dict(answer='厂家资料列出Luna 6的屏幕为6英寸。',
                evidence=[dict(source_id='aid-zoomax-luna6')])))
        service = TaskService(complete, enable_sku_recheck=False)
        result = await service.process_turn(dict(scene='aid', text=text, images=[photo()]))

        sources = prompt_context(complete)['sources']
        self.assertIn('aid-zoomax-luna6', [source['id'] for source in sources])
        self.assertTrue(any(source['text'] for source in sources))
        self.assertTrue(all(source['model'] == 'Luna 6' for source in sources))
        self.assertIn('aid-zoomax-luna6', [item['source_id'] for item in result['evidence']])

