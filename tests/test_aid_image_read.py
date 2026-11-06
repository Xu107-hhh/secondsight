import json
import unittest
from unittest.mock import AsyncMock

import shopping_service
from shopping_web import search_query
from task_service import TaskService, _aid_label_fields
from test_generic_shopping_tasks import extracted
from test_task_service import image


class ShoppingPhotoTests(unittest.IsolatedAsyncioTestCase):
    async def test_translated_dimension_is_spoken_once_when_parenthesis_repeats_it(self):
        read = AsyncMock(side_effect=['屏幕是12-inch touch screen（12英寸触摸屏）。',
                                      '屏幕是12-inch touch screen（可旋转）。'])
        svc = TaskService(AsyncMock(), read_aid_labels=read)
        req = dict(scene='aid', text='请读图上的屏幕尺寸。', images=[image()])
        for ending in ('', '（可旋转）'):
            result = await svc.process_turn(req)
            self.assertEqual(result['speech'].count('12英寸'), 1)
            if ending:
                self.assertIn(ending, result['speech'])

    def test_only_supported_single_photo_questions_are_eligible(self):
        for text in ('请帮我读一下照片上的型号和屏幕尺寸', '请默读一下这张商品说明上的型号和屏幕尺寸。', '屏幕几英寸？', '这个多少钱？'):
            self.assertTrue(_aid_label_fields(text), text)
        for text in ('看图上多少钱，加运费到手多少？', '图上型号和价格符合我的预算吗',
                     '记住这张图上的型号', '请对比两张图上的屏幕尺寸', '图上写的是不含朗读的版本吗？'):
            self.assertEqual(_aid_label_fields(text), [], text)

    async def test_partial_read_uses_one_call_and_returns_signed_replayable_result(self):
        complete = AsyncMock(side_effect=AssertionError('unexpected shopping extraction'))
        read = AsyncMock(return_value='型号是 Luna 6，图中未显示标价。')
        service = TaskService(complete, read_aid_labels=read)
        request = dict(scene='aid', text='请读图上的型号和标价', images=[image()])
        result = await service.process_turn(request)
        self.assertIn('Luna 6', result['speech'])
        self.assertIn('标价', result['missing'])
        self.assertEqual(result['meta']['llm_calls'], 1)
        self.assertTrue(result['meta']['aid_image_read'])
        self.assertIsNone(search_query(result, 'turn', request['text']))
        self.assertEqual(result['state']['revision'], 1)
        self.assertEqual(service._state(result['state'])['images'][0]['id'], 'photo-1')
        self.assertNotIn('data:image', json.dumps(result['state']))
        for photos, expected in ((request['images'], '你提供的这张商品图'), ([], '图片已经改变')):
            source = await service.process_turn(dict(scene='aid', text='刚才的依据呢？', state=result['state'], images=photos))
            self.assertIn(expected, source['answer'])
            self.assertEqual(source['evidence'], [])
        complete.assert_not_awaited()
        read.assert_awaited_once()

    async def test_replaced_or_removed_image_is_excluded_from_the_next_model_context(self):
        for new_images in ([], [image('photo-1', suffix='AAAA')]):
            with self.subTest(replaced=bool(new_images)):
                complete = AsyncMock(return_value=extracted('audio_player', entry_mode='needs', candidate_present=False))
                service = TaskService(complete, read_aid_labels=AsyncMock(return_value='型号是 ProofOldModel。'))
                first = await service.process_turn(dict(scene='aid', images=[image()], text='图上的型号是什么？'))
                result = await service.process_turn(dict(scene='aid', images=new_images, text='我想另选一款听书机，使用实体按键。',
                                                         state=first['state']))
                complete.assert_awaited_once()
                content = complete.await_args.args[0][-1]['content'][0]['text']
                self.assertNotIn('ProofOldModel', content)
                self.assertNotIn('aid_image_read', result['state'])

    async def test_catalogue_shortcut_uses_authoritative_source_for_exact_model_only(self):
        service = TaskService(AsyncMock(side_effect=AssertionError('unexpected model call')))
        result = await service.process_turn(dict(scene='aid', text='卖家说是 Ambutech PAS 标准手柄款，能折叠吗？'))
        self.assertEqual(result['meta']['llm_calls'], 0)
        self.assertIn('可以折叠', result['answer'])
        self.assertIn('aid-ambutech-pas', result['state']['selected_source_ids'])
        self.assertEqual(result['state']['shopping']['objects'][0]['identity']['model'], 'PAS')
        online = await service.process_turn(dict(scene='aid', text='我在线上看到 Ambutech PGS 标准手柄款，还没有实物。这款能折叠吗？'))
        self.assertEqual(online['meta']['llm_calls'], 0)
        self.assertTrue(online['state']['shopping']['objects'][0]['seller_material_only'])
        self.assertEqual(online['state']['selected_source_ids'], ['aid-ambutech-pgs'])
        for words in ('PAS 加强手柄能折叠吗？', 'PAS 或 PGS 能折叠吗？', 'PAS 能折叠吗，我预算两百元'):
            self.assertIsNone(shopping_service.named_catalogue_question(words, {}, service.sources), words)
