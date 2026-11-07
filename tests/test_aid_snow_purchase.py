"""Snow purchase questions bind a seller quote or the exact verified image receipt."""
import json
import unittest
from unittest.mock import AsyncMock
from task_service import TaskError, TaskService
from test_generic_shopping_tasks import extracted
from test_task_service import image


class SnowSkuRouteTests(unittest.IsolatedAsyncioTestCase):
    async def test_attributed_model_can_be_reported_as_told_to_the_user(self):
        complete = AsyncMock(side_effect=AssertionError('known seller model does not need model extraction'))
        result = await TaskService(complete).process_turn(dict(scene='aid',
            text='卖家告诉我这台是 Snow 12。我选的这个版本到手就可以朗读纸书吗？'))
        self.assertIn('aid-zoomax-snow12-ocr-version', [s['source_id'] for s in result['evidence']])
        self.assertIn('不能确认', result['answer'])
        complete.assert_not_awaited()

    async def test_new_seller_model_is_not_overridden_by_the_same_old_snow_photo(self):
        for model in ('ABC', 'Snow 12 Pro'):
            with self.subTest(model=model):
                quoted = '卖家说这款叫 ' + model
                complete = AsyncMock(return_value=extracted('magnifier', candidate_present=True,
                    entry_mode='product', identity=dict(model=model, quote=quoted, origin='user')))
                svc = TaskService(complete, read_aid_labels=AsyncMock(return_value='型号是 Snow 12。'))
                photo = image()
                first = await svc.process_turn(dict(scene='aid', text='请读图上型号。', images=[photo]))
                result = await svc.process_turn(dict(scene='aid', text=quoted + '，我选的这台到手能朗读吗？',
                    state=first['state'], images=[photo]))
                self.assertEqual(result['state']['shopping']['objects'][0]['identity']['model'], model)
                self.assertNotIn('aid-zoomax-snow12-ocr-version', result['state']['selected_source_ids'])
                complete.assert_awaited_once()

    async def test_incomplete_image_extraction_returns_only_the_unverified_next_step(self):
        svc = TaskService(AsyncMock(return_value='{}'))
        r = await svc.process_turn(dict(scene='aid', images=[image()],
            text='那这张图能确认我买的版本已经开通朗读了吗？'))
        self.assertEqual(r['evidence'], [])
        self.assertTrue(r['meta']['screenshot_unverified'])
        self.assertIn('没能从图中核实', r['answer'])
        self.assertFalse(r['state']['shopping']['objects'])

    async def test_seller_model_is_attributed_and_not_an_activation_claim(self):
        for text, quote in [('卖家说这款叫Snow十二，我选的这台到手就能朗读吗？','Snow十二'),
                            ('卖家标的是 Snow 12，买来能直接把纸书读给我听吗？','Snow 12')]:
            complete = AsyncMock(side_effect=AssertionError('known model needs no extraction'))
            res = await TaskService(complete).process_turn(dict(scene='aid', text=text))
            self.assertEqual(res['meta']['llm_calls'], 0)
            self.assertIn('卖家说的是 Snow 12', res['speech'])
            obj = res['state']['shopping']['objects'][0]
            self.assertEqual(obj['identity']['model'], 'Snow 12')
            self.assertIn(quote, obj['identity']['quote'])
            self.assertNotIn('已激活', res['speech'])
            self.assertIn('激活状态仍需确认', res['speech'])
            self.assertEqual(res['state']['selected_source_ids'], ['aid-zoomax-snow12-ocr-version'])
            complete.assert_not_awaited()

    async def test_bound_photo_is_read_again_for_sku_and_activation(self):
        photo = image()
        complete = AsyncMock(return_value=json.dumps(dict(sku_quote='已选套餐：Snow 12 OCR版', activation_quote='Snow 12所选版朗读已激活')))
        service = TaskService(complete, read_aid_labels=AsyncMock(return_value='型号是 Snow 12，屏幕尺寸12英寸。'))
        first = await service.process_turn(dict(scene='aid', text='读图上型号和屏幕尺寸', images=[photo]))
        following = await service.process_turn(dict(scene='aid', text='这页说明能看出朗读版开通了没？', images=[photo], state=first['state']))
        self.assertIn('OCR版', following['answer'])
        self.assertIn('标注为「已激活」', following['answer'])
        self.assertEqual(following['meta']['llm_calls'], 1)
        self.assertEqual(following['evidence'][0]['source_id'], 'aid-zoomax-snow12-ocr-version')
        self.assertEqual(complete.await_args.args[0][-1]['content'][0]['image_url']['url'], photo['data_url'])

    async def test_removed_replaced_or_unknown_photo_never_reuses_snow_source(self):
        for reading, photos in [('型号是 Snow 12。', []), ('型号是 Snow 12。', [image(suffix='AAAA')]),
                                ('型号是 Snow 12 Pro。', [image()]), ('型号不确定，可能是 Snow 12。', [image()])]:
            complete = AsyncMock(return_value=extracted('magnifier', candidate_present=True, entry_mode='product'))
            svc = TaskService(complete, read_aid_labels=AsyncMock(return_value=reading))
            first = await svc.process_turn(dict(scene='aid', text='请读图上型号。', images=[image()]))
            later = await svc.process_turn(dict(scene='aid', text='那这张图能确认我买的版本已经开通朗读了吗？', state=first['state'], images=photos))
            self.assertNotIn('aid-zoomax-snow12-ocr-version', later['state']['selected_source_ids'], (reading, photos))

    async def test_missing_identity_and_unknown_seller_model_get_a_verifiable_question(self):
        for text in ['我选的这台能朗读吗？', '卖家说这款叫Snow 12 Pro，我选的这台到手就能朗读吗？']:
            complete = AsyncMock(side_effect=AssertionError())
            res = await TaskService(complete).process_turn(dict(scene='aid', text=text))
            self.assertFalse(res['evidence']); self.assertIn('具体型号和版本', res['answer']); self.assertIn('问卖家', res['answer'])

    async def test_new_item_uses_normal_flow_and_prior_model_is_not_bound(self):
        complete = AsyncMock(return_value=extracted('audio_player', candidate_present=True, entry_mode='product'))
        svc = TaskService(complete, read_aid_labels=AsyncMock(return_value='型号是 Snow 12。'))
        first = await svc.process_turn(dict(scene='aid', text='请读图上型号。', images=[image()]))
        result = await svc.process_turn(dict(scene='aid', text='换成另一款听书机，我选的这台能朗读吗？', state=first['state'], images=[image()]))
        self.assertNotIn('aid-zoomax-snow12-ocr-version', result['state']['selected_source_ids'])
        self.assertNotIn('aid_image_read', result['state'])
        complete.assert_awaited_once()

    async def test_provider_error_does_not_turn_into_success(self):
        svc = TaskService(AsyncMock(side_effect=TaskError(429,'繁忙')), read_aid_labels=AsyncMock(return_value='型号是 Snow 12。'))
        first = await svc.process_turn(dict(scene='aid', text='请读图上型号。', images=[image()]))
        with self.assertRaises(TaskError) as caught:
            await svc.process_turn(dict(scene='aid', text='那这张图能确认我买的版本已经开通朗读了吗？', state=first['state'], images=[image()]))
        self.assertEqual(caught.exception.status_code, 429)

    async def test_missing_manual_does_not_assert_an_upgrade_path(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError()))
        del svc.sources['aid-zoomax-snow12-ocr-version']
        result = await svc.process_turn(dict(scene='aid', text='卖家说这款叫Snow十二，我选的这台到手就能朗读吗？'))
        self.assertEqual(result['evidence'], [])
        self.assertNotIn('该系列有', result['answer'])
        self.assertNotIn('经销商升级', result['answer'])

    async def test_changed_model_variant_does_not_inherit_prior_snow_manual(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError()))
        first = await svc.process_turn(dict(scene='aid', text='卖家说这款叫Snow十二，我选的这台到手就能朗读吗？'))
        second = await svc.process_turn(dict(scene='aid', state=first['state'], text='卖家说这款叫 Snow 12 Pro，我选的这台到手就能朗读吗？'))
        self.assertEqual(second['evidence'], [])
        self.assertEqual(second['state']['shopping']['objects'][0]['identity']['model'], 'Snow 12 Pro')
