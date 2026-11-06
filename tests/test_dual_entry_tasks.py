"""Exercise the actual task flow; only external model extraction is controlled."""
import unittest

from task_service import TaskService, TaskError
from test_generic_shopping_tasks import Complete, extracted
from test_task_service import image


def clarification(key, value, status='answered'):
    return dict(key=key, value=value, quote=value, status=status)


class DualEntryTaskTests(unittest.IsolatedAsyncioTestCase):
    async def test_model_routes_both_ways_without_frontend_selection(self):
        complete = Complete(
            extracted('audio_player', entry_mode='needs', candidate_present=False),
            extracted('audio_player', entry_mode='product', candidate_present=True),
            extracted('audio_player', entry_mode='needs', candidate_present=False))
        service = TaskService(complete)
        state = None
        for text, expected in [('帮我解决阅读困难', 'needs'), ('看看这个是否合适', 'product'),
                               ('先放下这件，继续整理我的使用需求', 'needs')]:
            result = await service.process_turn(dict(scene='aid', text=text, state=state))
            state = result['state']
            self.assertEqual(state['shopping']['entry_mode'], expected)
            self.assertEqual(result['meta']['llm_calls'], 1)
        self.assertEqual(len(state['shopping']['objects']), 1)

    async def test_background_image_does_not_force_product_branch(self):
        service = TaskService(Complete(extracted('unknown', entry_mode='needs', candidate_present=False)))
        result = await service.process_turn(dict(scene='aid', text='我想先梳理需要什么帮助', images=[image()]))
        self.assertEqual(result['state']['shopping']['entry_mode'], 'needs')
        self.assertEqual(result['state']['shopping']['objects'], [])

    async def test_return_to_needs_keeps_candidate_but_does_not_recite_it(self):
        service = TaskService(Complete(
            extracted('audio_player', entry_mode='product', candidate_present=True,
                identity=dict(model='Reader-Q', origin='user', quote='型号是Reader-Q'),
                seller_claims=[dict(attribute='compatibility', value='支持MP3', quote='卖家说支持MP3', origin='seller_text')]),
            extracted('audio_player', entry_mode='needs', candidate_present=True,
                needs=[dict(key='priority',value='操作简单',quote='我更在意操作简单')],
                clarifications=[clarification('audio_player.controls','我更在意操作简单')])) )
        first = await service.process_turn(dict(scene='aid',text='这台听书机型号是Reader-Q，卖家说支持MP3'))
        result = await service.process_turn(dict(scene='aid',state=first['state'],
            text='先不看这款，先帮我理清需求。我更在意操作简单'))
        self.assertEqual(len(result['state']['shopping']['objects']),1)
        self.assertEqual(result['state']['shopping']['objects'][0]['identity']['model'],'Reader-Q')
        self.assertEqual(result['state']['shopping']['entry_mode'],'needs')
        self.assertNotIn('Reader-Q', result['speech'])
        self.assertNotIn('卖家', result['speech'])
        self.assertEqual(result['speech'].count('操作简单'),1)
        self.assertEqual(result['evidence'],[])
        self.assertLessEqual(len(result['speech']),140)

    async def test_needs_entry_asks_audible_question_without_creating_product(self):
        service = TaskService(Complete(extracted('unknown', candidate_present=False,
            needs=[dict(key='budget', value='500元以内', quote='500元以内')])))
        result = await service.process_turn(dict(shopping_entry='needs', text='预算500元以内，帮我找合适的辅具'))
        current = result['state']['shopping']
        self.assertEqual(current['entry_mode'], 'needs')
        self.assertEqual(current['objects'], [])
        self.assertEqual(current['dialogue_pending'], 'generic.task')
        self.assertIn('？', result['speech'])
        self.assertIn(result['next_steps'][0], result['speech'])

    async def test_product_photo_enters_common_flow_without_model_name(self):
        service = TaskService(Complete(extracted('audio_player', candidate_present=True)))
        result = await service.process_turn(dict(shopping_entry='product', text='这件怎么样', images=[image()]))
        current = result['state']['shopping']
        self.assertEqual(current['entry_mode'], 'product')
        self.assertEqual(len(current['objects']), 1)
        self.assertIsNone(current['objects'][0]['identity'])
        self.assertTrue(current['dialogue_pending'].startswith('audio_player.'))
        self.assertIn('？', result['speech'])
        self.assertEqual(result['evidence'], [])

    async def test_implicit_non_cane_photo_can_enter_shared_shopping(self):
        service = TaskService(Complete(extracted('braille_display', candidate_present=True)))
        result = await service.process_turn(dict(text='这件适合我吗', images=[image()]))
        current = result['state']['shopping']
        self.assertTrue(current['active'])
        self.assertEqual(current['objects'][0]['category'], 'braille_display')
        self.assertEqual(current['dialogue_pending'], 'braille_display.compatibility')

    async def test_short_answers_advance_and_all_answered_topics_are_not_reasked(self):
        service = TaskService(Complete(
            extracted('audio_player', candidate_present=True),
            extracted('audio_player', clarifications=[clarification('audio_player.content', '我用电脑里的MP3文件')]),
            extracted('audio_player', clarifications=[clarification('audio_player.controls', '我习惯实体按键和语音提示')]),
            extracted('audio_player', clarifications=[clarification('audio_player.context', '在家离线听中文，每次两小时')]),
            extracted('audio_player')))
        first = await service.process_turn(dict(scene='aid', shopping_entry='product', text='这台听书机怎么样'))
        state = first['state']
        questions = [state['shopping']['dialogue_pending']]
        for text in ['我用电脑里的MP3文件', '我习惯实体按键和语音提示', '在家离线听中文，每次两小时']:
            result = await service.process_turn(dict(scene='aid', state=state, text=text))
            state = result['state']
            if state['shopping']['dialogue_pending']:
                questions.append(state['shopping']['dialogue_pending'])
        self.assertEqual(len(questions), len(set(questions)))
        self.assertIsNone(state['shopping']['dialogue_pending'])
        final = await service.process_turn(dict(scene='aid', state=state, text='根据已有信息继续'))
        self.assertIsNone(final['state']['shopping']['dialogue_pending'])
        self.assertEqual(len(final['state']['shopping']['clarifications']), 3)

    async def test_declined_and_unknown_answers_remain_gaps_without_repetition(self):
        service = TaskService(Complete(extracted('braille_display', candidate_present=True),
            extracted('braille_display', clarifications=[clarification('braille_display.compatibility', '我不知道', 'unknown')]),
            extracted('braille_display', clarifications=[clarification('braille_display.task', '暂时不想回答', 'declined')]),
            extracted('braille_display')))
        result = await service.process_turn(dict(scene='aid', text='这台点显器怎么样'))
        first_key = result['state']['shopping']['dialogue_pending']
        result = await service.process_turn(dict(scene='aid', state=result['state'], text='我不知道'))
        self.assertNotEqual(result['state']['shopping']['dialogue_pending'], first_key)
        result = await service.process_turn(dict(scene='aid', state=result['state'], text='暂时不想回答'))
        result = await service.process_turn(dict(scene='aid', state=result['state'], text='先按现有资料判断'))
        statuses = {v['key']: v['status'] for v in result['state']['shopping']['clarifications']}
        self.assertEqual(statuses['braille_display.compatibility'], 'unknown')
        self.assertEqual(statuses['braille_display.task'], 'declined')
        self.assertNotIn(result['state']['shopping']['dialogue_pending'], ('braille_display.compatibility', 'braille_display.task'))

    async def test_explicit_attribute_answer_preserves_cane_evidence(self):
        service = TaskService(Complete(extracted('cane', candidate_present=True,
            identity=dict(model='PAS', origin='user', quote='PAS'), intent='attribute', question_attribute='foldable')))
        result = await service.process_turn(dict(scene='aid', shopping_entry='product', text='这根PAS盲杖可以折叠吗'))
        self.assertIn('可以折叠', result['answer'])
        self.assertIn('aid-ambutech-pas', [e['source_id'] for e in result['evidence']])

    async def test_magnifier_reading_configuration_survives_added_question(self):
        service = TaskService(Complete(extracted('magnifier', candidate_present=True,
            identity=dict(model='Snow 12', origin='user', quote='Snow 12'))))
        result = await service.process_turn(dict(scene='aid', shopping_entry='product', text='想买Snow 12，到手能朗读吗'))
        self.assertIn('所选', result['answer'])
        self.assertIn('激活', result['answer'])
        self.assertIn('aid-zoomax-snow12-ocr-version', [e['source_id'] for e in result['evidence']])

    async def test_explicit_visual_request_leaves_entry_context(self):
        ordinary = '{"answer":"请提供杯子照片。","domain":"general","goal":"看杯子"}'
        service = TaskService(Complete(extracted('audio_player', candidate_present=False), ordinary))
        first = await service.process_turn(dict(scene='aid', shopping_entry='needs', text='想买听书机'))
        result = await service.process_turn(dict(scene='aid', shopping_entry='needs', state=first['state'], text='看看杯子是什么颜色'))
        self.assertFalse(result['state']['shopping']['active'])
        self.assertEqual(result['answer'], '请提供杯子照片。')

    async def test_injection_aid_has_own_questions_without_cane_assumptions(self):
        service = TaskService(Complete(extracted('injection_aid', candidate_present=False)))
        result = await service.process_turn(dict(scene='aid', shopping_entry='needs', text='我想选注射辅助器'))
        self.assertEqual(result['state']['shopping']['category'], 'injection_aid')
        self.assertEqual(result['state']['shopping']['dialogue_pending'], 'injection_aid.fit')
        self.assertNotIn('杖尖', result['speech'])
        self.assertNotIn('毫升', result['speech'])

    async def test_material_action_constraint_continues_previous_attribute_gap(self):
        service = TaskService(Complete(
            extracted('cane', candidate_present=True, question_attributes=['telescopic', 'extended_length']),
            extracted('cane', constraints=[dict(action='reposition_camera', reason='unable', quote='不方便移动镜头')]),
            extracted('cane')))
        first = await service.process_turn(dict(scene='aid', text='这根能伸缩，展开超过1米吗'))
        result = await service.process_turn(dict(scene='aid', state=first['state'], text='我现在不方便移动镜头，能不能先用资料看'))
        self.assertIsNone(result['state']['shopping']['dialogue_pending'])
        self.assertIn('展开', result['answer'])
        self.assertIn('文字资料', result['speech'])
        self.assertNotIn('主要需要它帮助探路', result['answer'])
        third = await service.process_turn(dict(scene='aid', state=result['state'], text='先继续了解我的使用需求'))
        self.assertIsNotNone(third['state']['shopping']['dialogue_pending'])

    async def test_invalid_entry_cannot_change_signed_task(self):
        with self.assertRaises(TaskError) as caught:
            await TaskService(Complete()).process_turn(dict(shopping_entry='invalid', text='想买辅具'))
        self.assertEqual(caught.exception.status_code, 422)


if __name__ == '__main__':
    unittest.main()
