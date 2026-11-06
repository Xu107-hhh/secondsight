"""Task integration using controlled extraction, not a model accuracy evaluation."""
import json
import unittest

from task_service import TaskError, TaskService


def extracted(category='audio_player', **patch):
    legacy = patch.pop('legacy', {})
    result = dict(answer='正在核对', domain='aid', goal='辅具选购',
        facts=[], evidence=[], missing=[], next_steps=[], warnings=[], restrictions=[],
        shopping_update=dict(category=category, **patch))
    result.update(legacy)
    return json.dumps(result, ensure_ascii=False)


class Complete:
    def __init__(self, *replies):
        self.replies = list(replies)
        self.messages = []

    async def __call__(self, messages):
        self.messages.append(messages)
        return self.replies.pop(0)


class GenericShoppingTaskTests(unittest.IsolatedAsyncioTestCase):
    async def test_need_without_candidate_stays_in_purchase_task(self):
        complete = Complete(extracted('unknown', candidate_present=False,
            needs=[dict(key='goal', value='听读纸质书', quote='想找能听读纸质书的工具')]))
        result = await TaskService(complete).process_turn(dict(scene='aid', text='想找能听读纸质书的工具'))
        shopping = result['state']['shopping']
        self.assertTrue(shopping['active'])
        self.assertEqual(shopping['objects'], [])
        self.assertIsNone(shopping['current_object_id'])
        self.assertIn('听读纸质书', result['answer'])
        self.assertNotIn('盲杖', result['answer'])

    async def test_other_device_can_complete_need_material_comparison_and_stop(self):
        complete = Complete(
            extracted(candidate_present=False, needs=[dict(key='goal', value='听书', quote='我想买听书机')]),
            extracted(candidate_present=True, identity=dict(model='Book-A', origin='user', quote='这台是Book-A'),
                details=[dict(attribute='内容导入', value='支持USB导入', quote='卖家说支持USB导入', origin='seller_text')]),
            extracted(object_action='new', object_quote='换另一台', candidate_present=True,
                identity=dict(model='Book-B', origin='user', quote='这台是Book-B'),
                details=[dict(attribute='内容导入', value='只支持联网下载', quote='卖家说只支持联网下载', origin='seller_text')]),
            extracted(intent='compare', needs=[dict(key='priority', value='USB导入', quote='我更在意USB导入')]),
            extracted(intent='stop'))
        service = TaskService(complete)
        state = None
        for text in ['我想买听书机', '这台是Book-A，卖家说支持USB导入',
                     '换另一台，这台是Book-B，卖家说只支持联网下载', '比较两台，我更在意USB导入']:
            result = await service.process_turn(dict(scene='aid', state=state, text=text))
            state = result['state']
        self.assertEqual([o['category'] for o in state['shopping']['objects']], ['audio_player', 'audio_player'])
        self.assertIn('USB', result['answer'])
        self.assertIn('联网下载', result['answer'])
        self.assertIn('卖家', result['answer'])
        self.assertNotIn('接头', result['answer'])
        self.assertEqual(result['evidence'], [])
        ended = await service.process_turn(dict(scene='aid', state=state, text='先不买了'))
        self.assertFalse(ended['state']['shopping']['active'])

    async def test_named_other_device_enters_without_scene_hint(self):
        complete = Complete(extracted('braille_display', candidate_present=False,
            needs=[dict(key='goal', value='盲文点显器', quote='想买盲文点显器')]))
        result = await TaskService(complete).process_turn(dict(text='想买盲文点显器'))
        self.assertTrue(result['state']['shopping']['active'])
        self.assertEqual(result['state']['category'], 'braille_display')

    async def test_purchase_usage_does_not_become_travel_policy(self):
        complete = Complete(extracted(candidate_present=False,
            needs=[dict(key='usage', value='坐地铁时听书', quote='我想买坐地铁时听书用的听书机')]))
        result = await TaskService(complete).process_turn(dict(scene='aid', text='我想买坐地铁时听书用的听书机'))
        self.assertEqual(result['state']['domain'], 'aid')
        self.assertTrue(result['state']['shopping']['active'])
        self.assertEqual(len(complete.messages), 1)

    async def test_unknown_aid_material_is_retained_without_borrowing_catalogue(self):
        complete = Complete(extracted('other_aid', candidate_present=True,
            identity=dict(model='U-9', quote='这个辅具型号是U-9', origin='user'),
            details=[dict(attribute='操作', value='实体按键', quote='说明写着实体按键', origin='user_text')]))
        result = await TaskService(complete).process_turn(dict(scene='aid', text='这个辅具型号是U-9，说明写着实体按键，怎么选'))
        self.assertIn('实体按键', result['answer'])
        self.assertEqual(result['evidence'], [])
        self.assertNotIn('PAS', result['answer'])
        self.assertNotIn('Snow', result['answer'])

    async def test_switch_from_cane_preserves_needs_without_cane_claims_on_new_candidate(self):
        complete = Complete(extracted('cane', candidate_present=True,
                identity=dict(model='PAS', quote='这根是PAS', origin='user'),
                needs=[dict(key='budget', value='500元以内', quote='预算500元以内')]),
            extracted('wearable', candidate_present=True, object_action='new', object_quote='换另一件',
                identity=dict(model='Glass-X', quote='智能眼镜型号是Glass-X', origin='user')))
        service = TaskService(complete)
        first = await service.process_turn(dict(scene='aid', text='想买盲杖，这根是PAS，预算500元以内'))
        second = await service.process_turn(dict(scene='aid', state=first['state'], text='换另一件，智能眼镜型号是Glass-X'))
        self.assertEqual(second['state']['shopping']['objects'][1]['category'], 'wearable')
        self.assertEqual(second['state']['shopping']['needs'][0]['value'], '500元以内')
        self.assertNotIn('铝制杖身', second['answer'])
        self.assertFalse(any(e['source_id'].startswith('aid-ambutech') for e in second['evidence']))

    async def test_snow_purchase_keeps_configuration_and_activation_checks(self):
        patch = dict(candidate_present=True, identity=dict(model='Snow 12', quote='Snow 12', origin='user'))
        complete = Complete(extracted('magnifier', **patch))
        result = await TaskService(complete).process_turn(dict(scene='aid', text='想买Snow 12，到手就能朗读吗'))
        self.assertTrue(result['state']['shopping']['active'])
        self.assertEqual(result['state']['shopping']['objects'][0]['category'], 'magnifier')
        self.assertIn('所选', result['answer'])
        self.assertIn('激活', result['answer'])
        self.assertIn('aid-zoomax-snow12-ocr-version', [e['source_id'] for e in result['evidence']])
        self.assertNotIn('到手就能直接朗读', result['answer'])

    async def test_snow_actual_selection_survives_followup_in_common_task(self):
        complete = Complete(extracted('magnifier', candidate_present=True,
                identity=dict(model='Snow 12', quote='Snow 12', origin='user')),
            extracted('magnifier'))
        service = TaskService(complete)
        first = await service.process_turn(dict(scene='aid', text='想买Snow 12，到手能朗读吗'))
        second = await service.process_turn(dict(scene='aid', state=first['state'], text='我选的是不含朗读版，需要另购升级'))
        self.assertTrue(second['state']['shopping']['active'])
        self.assertIn('不含朗读', second['answer'])
        self.assertIn('升级', second['answer'])

    async def test_echoed_record_ids_are_regenerated_without_losing_configuration(self):
        service = TaskService(Complete(
            extracted('magnifier', candidate_present=True,
                identity=dict(model='Snow 12', quote='Snow 12', origin='user')),
            extracted('magnifier', needs=[dict(key='priority', value='需要另购升级',
                quote='需要另购升级', id='need-priority', turn_revision=999)])))
        first = await service.process_turn(dict(scene='aid', text='想买Snow 12，到手能朗读吗'))
        result = await service.process_turn(dict(scene='aid', state=first['state'], text='我选的是不含朗读版，需要另购升级'))
        self.assertIn('不含朗读', result['answer'])
        self.assertIn('升级', result['answer'])
        self.assertTrue(all(n['turn_revision'] != 999 for n in result['state']['shopping']['needs']))
        self.assertNotIn('优先考虑', result['answer'])

    async def test_shared_and_legacy_extraction_of_same_configuration_is_not_a_conflict(self):
        service = TaskService(Complete(
            extracted('magnifier', candidate_present=True,
                identity=dict(model='Snow 12', quote='Snow 12', origin='user')),
            extracted('magnifier', details=[dict(attribute='sale_configuration', value='不含朗读版',
                quote='我选的是不含朗读版', origin='user_text')])))
        first = await service.process_turn(dict(scene='aid', text='想买Snow 12，到手能朗读吗'))
        result = await service.process_turn(dict(scene='aid', state=first['state'], text='我选的是不含朗读版，需要另购升级'))
        self.assertIn('不含朗读版', result['answer'])
        self.assertIn('升级', result['answer'])
        self.assertNotIn('说法不一致', result['answer'])

    async def test_complete_configuration_quote_replaces_clipped_negation_in_rendering(self):
        service = TaskService(Complete(extracted('magnifier', candidate_present=True,
            identity=dict(model='Snow 12', quote='Snow 12', origin='user'),
            details=[dict(attribute='sale_configuration', value='含朗读版', quote='含朗读版', origin='user_text')])))
        result = await service.process_turn(dict(scene='aid', text='想买Snow 12，Snow 12所选版本是不含朗读版'))
        self.assertIn('不含朗读版', result['answer'])
        self.assertNotIn('原话是“含朗读版”', result['answer'])

    async def test_explicit_stop_remains_available_without_a_model_response(self):
        for ending in ('先不买了。', '先不选了', '结束选购'):
            with self.subTest(ending=ending):
                complete = Complete(extracted(candidate_present=False))
                service = TaskService(complete)
                first = await service.process_turn(dict(scene='aid', text='想买听书机'))
                result = await service.process_turn(dict(scene='aid', state=first['state'], text=ending))
                self.assertFalse(result['state']['shopping']['active'])
                self.assertEqual(len(complete.messages), 1)

    async def test_metadata_tolerance_does_not_accept_unquoted_or_unknown_fields(self):
        for need in [dict(key='budget', value='500元', quote='预算500元', id='need-budget'),
                     dict(key='goal', value='听书', quote='想买听书机', invented=True)]:
            with self.subTest(need=need):
                service = TaskService(Complete(extracted(candidate_present=False, needs=[need])))
                with self.assertRaises(TaskError) as caught:
                    await service.process_turn(dict(scene='aid', text='想买听书机'))
                self.assertEqual(caught.exception.status_code, 502)

    async def test_scene_hint_does_not_capture_explicit_ordinary_visual_request(self):
        normal = json.dumps(dict(answer='请提供杯子照片。', domain='general', goal='看杯子'))
        complete = Complete(extracted(candidate_present=False), normal)
        service = TaskService(complete)
        first = await service.process_turn(dict(scene='aid', text='想买听书机'))
        result = await service.process_turn(dict(scene='aid', state=first['state'], text='看看杯子是什么颜色'))
        self.assertFalse(result['state']['shopping']['active'])
        self.assertEqual(result['answer'], '请提供杯子照片。')

    async def test_stop_without_candidate_and_next_action_are_safe(self):
        complete = Complete(extracted('unknown', candidate_present=False), extracted('unknown', intent='stop'))
        service = TaskService(complete)
        first = await service.process_turn(dict(scene='aid', text='我想找个辅具但还没看商品'))
        replay = await service.process_turn(dict(scene='aid', state=first['state'], action='next'))
        self.assertTrue(replay['answer'])
        result = await service.process_turn(dict(scene='aid', state=replay['state'], text='先不选了'))
        self.assertFalse(result['state']['shopping']['active'])
        self.assertEqual(result['state']['shopping']['objects'], [])

    async def test_travel_fast_path_ends_shared_purchase_context(self):
        service = TaskService(Complete(extracted(candidate_present=False)))
        first = await service.process_turn(dict(scene='aid', text='想买听书机'))
        result = await service.process_turn(dict(scene='aid', state=first['state'], text='坐公交需要什么协助'))
        self.assertEqual(result['state']['domain'], 'travel')
        self.assertFalse(result['state']['shopping']['active'])

    async def test_model_name_collision_cannot_borrow_cane_specification(self):
        service = TaskService(Complete(extracted('wearable', candidate_present=True,
            identity=dict(model='PAS', quote='智能眼镜型号是PAS', origin='user'),
            intent='attribute', question_attribute='foldable')))
        result = await service.process_turn(dict(scene='aid', text='智能眼镜型号是PAS，能折叠吗'))
        self.assertEqual(result['evidence'], [])
        self.assertNotIn('可以折叠', result['answer'])

    async def test_third_candidate_requests_a_slot_then_replaces_only_that_candidate(self):
        def candidate(name, **patch):
            return extracted(candidate_present=True, identity=dict(model=name, origin='user', quote=name), **patch)
        service = TaskService(Complete(candidate('Book-A'),
            candidate('Book-B', object_action='new', object_quote='换另一台'),
            candidate('Book-C', object_action='new', object_quote='换另一台'),
            candidate('Book-C', object_action='replace', object_quote='替换第一件', object_id='A')))
        first = await service.process_turn(dict(scene='aid', text='这台听书机型号是Book-A'))
        second = await service.process_turn(dict(scene='aid', state=first['state'], text='换另一台，型号是Book-B'))
        with self.assertRaises(TaskError) as caught:
            await service.process_turn(dict(scene='aid', state=second['state'], text='换另一台，型号是Book-C'))
        self.assertEqual(caught.exception.status_code, 422)
        self.assertIn('替换', caught.exception.detail)
        replacement = await service.process_turn(dict(scene='aid', state=second['state'], text='替换第一件，型号是Book-C'))
        objects = replacement['state']['shopping']['objects']
        self.assertEqual([o['identity']['model'] for o in objects], ['Book-C', 'Book-B'])

    async def test_ambiguous_correction_does_not_create_a_candidate(self):
        service = TaskService(Complete(extracted('unknown', candidate_present=False),
            extracted('unknown', candidate_present=False, intent='correct')))
        first = await service.process_turn(dict(scene='aid', text='想找能听读的辅具，还没有具体商品'))
        result = await service.process_turn(dict(scene='aid', state=first['state'], text='刚才说错了'))
        self.assertEqual(result['state']['shopping']['objects'], [])
        self.assertIn('更正', result['answer'])

    async def test_same_model_candidates_keep_distinct_configuration_and_activation(self):
        def fact(key, value, quote):
            return dict(key=key, value=value, quote=quote, origin='user', subject='Snow 12')
        a_facts = [fact('sale_configuration', 'OCR版', 'Snow 12所选配置是OCR版'),
                   fact('reading_activation', '已激活', '卖家确认Snow 12所选朗读已激活')]
        b_facts = [fact('sale_configuration', '不含朗读版', 'Snow 12所选配置是不含朗读版')]
        for stale_b_facts in ([], b_facts):
            with self.subTest(repeated_old_extraction=bool(stale_b_facts)):
                complete = Complete(
                    extracted('magnifier', candidate_present=True, identity=dict(model='Snow 12', origin='user', quote='Snow 12'),
                        legacy=dict(facts=a_facts)),
                    extracted('magnifier', candidate_present=True, object_action='new', object_quote='换另一台',
                        identity=dict(model='Snow 12', origin='user', quote='Snow 12'), legacy=dict(facts=b_facts)),
                    extracted('magnifier', object_action='select', object_id='A', object_quote='回看第一台', legacy=dict(facts=stale_b_facts)))
                service = TaskService(complete)
                first = await service.process_turn(dict(scene='aid', text='想买Snow 12，Snow 12所选配置是OCR版，卖家确认Snow 12所选朗读已激活'))
                second = await service.process_turn(dict(scene='aid', state=first['state'], text='换另一台Snow 12，Snow 12所选配置是不含朗读版'))
                result = await service.process_turn(dict(scene='aid', state=second['state'], text='回看第一台，它所选的版本能直接朗读吗'))
                self.assertEqual(result['state']['shopping']['current_object_id'], 'A')
                self.assertIn('OCR版', result['answer'])
                self.assertIn('已激活', result['answer'])
                self.assertNotIn('所选版本是不含朗读版', result['answer'])
                self.assertNotIn('还没有明确的功能或配置材料', result['answer'])

    async def test_same_model_comparison_includes_each_candidates_configuration(self):
        def fact(key, value, quote):
            return dict(key=key, value=value, quote=quote, origin='user', subject='Snow 12')
        service = TaskService(Complete(
            extracted('magnifier', candidate_present=True, identity=dict(model='Snow 12', origin='user', quote='Snow 12'),
                legacy=dict(facts=[fact('sale_configuration', 'OCR版', 'Snow 12所选配置是OCR版'),
                    fact('reading_activation', '已激活', '卖家确认Snow 12所选朗读已激活')])),
            extracted('magnifier', candidate_present=True, object_action='new', object_quote='换另一台',
                identity=dict(model='Snow 12', origin='user', quote='Snow 12'),
                legacy=dict(facts=[fact('sale_configuration', '不含朗读版', 'Snow 12所选配置是不含朗读版')])),
            extracted('magnifier', intent='compare')))
        first = await service.process_turn(dict(scene='aid', text='想买Snow 12，Snow 12所选配置是OCR版，卖家确认Snow 12所选朗读已激活'))
        second = await service.process_turn(dict(scene='aid', state=first['state'], text='换另一台Snow 12，Snow 12所选配置是不含朗读版'))
        result = await service.process_turn(dict(scene='aid', state=second['state'], text='比较两台，哪台到手能朗读'))
        self.assertIn('第一件', result['answer'])
        self.assertIn('OCR版', result['answer'])
        self.assertIn('已激活', result['answer'])
        self.assertIn('第二件', result['answer'])
        self.assertIn('不含朗读版', result['answer'])
        self.assertNotIn('还没有明确的功能或配置材料', result['answer'])

    async def test_removed_only_model_photo_cannot_restore_snow_configuration_context(self):
        from test_task_service import image
        service = TaskService(Complete(
            extracted('magnifier', candidate_present=True,
                identity=dict(model='Snow 12', origin='image', image_id='photo-1', quote='Snow 12')),
            extracted('magnifier')), enable_sku_recheck=False)
        first = await service.process_turn(dict(scene='aid', text='这个助视器到手能朗读吗', images=[image()]))
        self.assertTrue(first['evidence'])
        result = await service.process_turn(dict(scene='aid', state=first['state'], text='继续核对所选版本能不能朗读', images=[]))
        self.assertIsNone(result['state']['shopping']['objects'][0]['identity'])
        self.assertEqual(result['evidence'], [])
        self.assertNotIn('Snow 12', result['answer'])


if __name__ == '__main__':
    unittest.main()
