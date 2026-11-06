"""Progressive aid questions exercise confirmed-user state, not model wording."""
import copy
import unittest

import shopping_service as s


class DialogueTests(unittest.TestCase):
    def state(self, category='audio_player', candidate=False, **patch):
        state = s.empty_shopping()
        state.update(active=True, category=category, dialogue_enabled=True, **patch)
        for need in state['needs']:
            need.setdefault('id', 'need-' + need['key'])
        if candidate:
            state = s.apply_update(state, s.ShoppingUpdate(category=category, candidate_present=True), 1)
        return state

    def reply(self, state, text='', **patch):
        update = s.ShoppingUpdate(category=state['category'], candidate_present=bool(state['objects']), **patch)
        base = dict(answer='已保留当前商品信息。', next_steps=[], missing=[], evidence=[])
        return s.guide_reply(state, base, update, text)

    def turn(self, state, text, **patch):
        update = s.ShoppingUpdate(**dict(dict(category=state['category']), **patch))
        update = s.normalize_update(update, text, state, [])
        update = s.validate_update(update, text, [], 2)
        return s.apply_update(state, update, 2), update

    def test_paraphrased_clarification_uses_only_verified_complete_quote(self):
        cases = [
            ('cane', 'cane.fit', '因为我个子比较高，我需要伸缩高度完全展开能在1米以上的盲杖',
             '个子比较高，需要伸缩高度完全展开能在1米以上'),
            ('audio_player', 'audio_player.controls', '我喜欢实体按键，而且需要语音提示',
             '实体按键和语音提示'),
        ]
        for category, key, quote, summary in cases:
            with self.subTest(category=category):
                state, update = self.turn(self.state(category), quote, clarifications=[
                    dict(key=key, value=summary, quote=quote)])
                self.assertEqual(state['clarifications'][0]['value'], quote)
                self.assertNotEqual(state['clarifications'][0]['value'], summary)

    def test_same_turn_complementary_priorities_do_not_request_correction(self):
        text = '先不看这款，先帮我理清需求。我更在意操作简单，希望有实体按键和语音提示。'
        state, update = self.turn(self.state(), text, entry_mode='needs', needs=[
            dict(key='priority', value='操作简单', quote='我更在意操作简单'),
            dict(key='priority', value='实体按键和语音提示', quote='希望有实体按键和语音提示')])
        self.assertIsNone(state['pending_question_key'])
        priority = next(n for n in state['needs'] if n['key'] == 'priority')
        self.assertIn('操作简单', priority['value'])
        self.assertIn('实体按键和语音提示', priority['value'])
        self.assertIn(priority['value'], text)

    def test_followup_does_not_recite_all_previous_conditions(self):
        state, _ = self.turn(self.state(), '我用电脑里的MP3文件', clarifications=[
            dict(key='audio_player.content', value='电脑里的MP3文件', quote='我用电脑里的MP3文件')])
        state, _ = self.turn(state, '我喜欢实体按键', clarifications=[
            dict(key='audio_player.controls', value='实体按键', quote='我喜欢实体按键')])
        state, reply = self.reply(state, '我喜欢实体按键')
        self.assertIn('实体按键', reply['answer'])
        self.assertNotIn('电脑里的MP3文件', reply['answer'])
        self.assertEqual(reply['answer'].count('？'), 1)

    def test_optional_bad_answer_does_not_block_valid_action_constraints(self):
        text = '我现在不方便移动镜头，也不想试着握持，能不能先用资料看？'
        state, update = self.turn(self.state('cane'), text,
            clarifications=[dict(key='generic.operation', value='不方便移动镜头，不想试着握持，先用资料看', quote=text)],
            constraints=[dict(action='reposition_camera', reason='inconvenient', quote='我现在不方便移动镜头')])
        self.assertEqual(update.clarifications, [])
        self.assertEqual(state['action_constraints'][0]['action'], 'reposition_camera')

    def test_summary_recovery_cannot_bypass_quote_provenance(self):
        cases = [
            ('我想买听书机', '我能熟练使用实体按键'),
            ('卖家说这台有语音提示', '这台有语音提示'),
            ('我需要' + '很长的条件' * 45, '我需要' + '很长的条件' * 45),
        ]
        for text, quote in cases:
            with self.subTest(quote=quote):
                answer = dict(key='audio_player.controls', value='虚构摘要', quote=quote)
                with self.assertRaises(ValueError):
                    s.validate_update(s.ShoppingUpdate(clarifications=[answer]), text, [], 1)
                state, update = self.turn(self.state(), text, clarifications=[answer])
                self.assertEqual(state['clarifications'], [])

    def test_each_category_can_finish_three_distinct_topics_without_repeating(self):
        expected = {
            'cane': ['cane.purpose', 'cane.fit', 'cane.handling'],
            'magnifier': ['magnifier.task', 'magnifier.effect', 'magnifier.operation'],
            'audio_player': ['audio_player.content', 'audio_player.controls', 'audio_player.context'],
            'braille_display': ['braille_display.compatibility', 'braille_display.task', 'braille_display.operation'],
            'wearable': ['wearable.task', 'wearable.controls', 'wearable.context'],
            'injection_aid': ['injection_aid.fit', 'injection_aid.confirmation', 'injection_aid.support'],
            'unknown': ['generic.task', 'generic.operation', 'generic.support'],
        }
        for category, keys in expected.items():
            with self.subTest(category=category):
                state = self.state(category, candidate=True)
                seen = []
                for key in keys:
                    state, reply = self.reply(state)
                    seen.append(state['dialogue_pending'])
                    self.assertEqual(reply['answer'].count('？'), 1)
                    state, update = self.turn(state, '暂时不知道', clarifications=[dict(
                        key=key, status='unknown', value='暂时不知道', quote='暂时不知道')])
                state, reply = self.reply(state)
                self.assertEqual(seen, keys)
                self.assertIsNone(state['dialogue_pending'])
                self.assertNotIn('？', reply['answer'])
                self.assertTrue(reply['missing'])

    def test_budget_does_not_answer_purpose_and_question_is_in_main_answer(self):
        state = self.state('cane', candidate=True, needs=[dict(key='budget', value='500元以内', quote='500元以内', id='need-budget')])
        state, reply = self.reply(state)
        self.assertEqual(state['dialogue_pending'], 'cane.purpose')
        self.assertIn('探路', reply['answer'])
        self.assertIn(reply['next_steps'][0], reply['answer'])

    def test_guided_cane_without_candidate_does_not_stack_legacy_and_new_questions(self):
        state = self.state('cane', needs=[dict(key='priority', value='结实', quote='想要结实')])
        update = s.ShoppingUpdate(category='cane', candidate_present=False)
        base = s.render_reply(state, s.choose_next_action(state, None, None), None)
        state, reply = s.guide_reply(state, base, update, '')
        self.assertEqual(reply['answer'].count('？'), 1)
        self.assertEqual(state['dialogue_pending'], 'cane.handling')
        self.assertIn('接头', reply['answer'])

    def test_short_followup_answers_pending_and_advances_to_next_topic(self):
        state, _ = self.reply(self.state('braille_display', candidate=True))
        state, update = self.turn(state, '苹果手机，用VoiceOver')
        self.assertEqual(update.clarifications[0].key, 'braille_display.compatibility')
        state, reply = self.reply(state)
        self.assertEqual(state['dialogue_pending'], 'braille_display.task')
        self.assertNotIn('准备连接', reply['answer'])

    def test_multiple_answers_in_one_turn_are_not_asked_again(self):
        state = self.state('audio_player')
        text = '我从电脑导入MP3；我习惯实体按键；我主要在家听书，每次两小时'
        answers = [dict(key=key, value=value, quote=value) for key, value in [
            ('audio_player.content', '我从电脑导入MP3'),
            ('audio_player.controls', '我习惯实体按键'),
            ('audio_player.context', '我主要在家听书，每次两小时')]]
        state, _ = self.turn(state, text, candidate_present=False, clarifications=answers)
        state, reply = self.reply(state)
        self.assertIsNone(state['dialogue_pending'])
        self.assertEqual(len(state['clarifications']), 3)
        self.assertEqual(state['objects'], [])
        self.assertNotIn('？', reply['answer'])

    def test_all_clarifications_are_visible_and_next_action_does_not_repeat_old_goal_question(self):
        state = self.state('unknown')
        text = '我想读纸质书；我只能单手操作；家里能帮我充电'
        state, update = self.turn(state, text, candidate_present=False, clarifications=[
            dict(key='generic.task', value='读纸质书', quote='我想读纸质书'),
            dict(key='generic.operation', value='只能单手操作', quote='我只能单手操作'),
            dict(key='generic.support', value='家里能帮我充电', quote='家里能帮我充电')])
        base = s.render_reply(state, s.choose_next_action(state, None, None), None)
        state, reply = s.guide_reply(state, base, update, text)
        self.assertIsNone(state['dialogue_pending'])
        for value in ('读纸质书', '只能单手操作', '家里能帮我充电'):
            self.assertIn(value, reply['answer'])
        self.assertFalse(any('最希望' in step or '？' in step for step in reply['next_steps']))
        self.assertIn('候选', reply['next_steps'][0])

    def test_existing_explicit_needs_satisfy_topics_without_new_extraction(self):
        state = self.state('audio_player', needs=[
            dict(key='goal', value='从电脑导入MP3', quote='我想从电脑导入MP3'),
            dict(key='priority', value='实体按键', quote='我需要实体按键'),
            dict(key='usage', value='每天在家听两小时', quote='每天在家听两小时')])
        state, reply = self.reply(state)
        self.assertIsNone(state['dialogue_pending'])
        self.assertNotIn('？', reply['answer'])

    def test_product_only_goal_does_not_satisfy_user_task(self):
        state = self.state('magnifier', needs=[dict(key='goal', value='想买助视器', quote='想买助视器')])
        state, _ = self.reply(state)
        self.assertEqual(state['dialogue_pending'], 'magnifier.task')

    def test_wanting_to_see_clearly_does_not_claim_a_known_reading_effect(self):
        state = self.state('magnifier', needs=[dict(key='goal', value='看清纸质书', quote='我想看清纸质书')])
        state, _ = self.reply(state)
        self.assertEqual(state['dialogue_pending'], 'magnifier.effect')

    def test_current_product_experience_can_answer_effect_without_reasking(self):
        state = self.state('magnifier', candidate=True,
            needs=[dict(key='goal', value='读纸质书', quote='我想读纸质书')])
        state['objects'][0]['experiences'] = [dict(dimension='reading_comfort', value='试过这台放大后能看清', quote='试过这台放大后能看清')]
        state, _ = self.reply(state)
        self.assertEqual(state['dialogue_pending'], 'magnifier.operation')

    def test_buying_a_braille_device_does_not_answer_content_task(self):
        state = self.state('braille_display', needs=[dict(key='goal', value='想买盲文点显器', quote='想买盲文点显器')],
            clarifications=[dict(key='braille_display.compatibility', value='苹果手机', quote='苹果手机', status='answered')])
        state, _ = self.reply(state)
        self.assertEqual(state['dialogue_pending'], 'braille_display.task')

    def test_personal_difficulty_reading_instructions_is_not_seller_material(self):
        state, _ = self.reply(self.state('injection_aid'))
        state, update = self.turn(state, '我看不懂说明书', clarifications=[dict(
            key='injection_aid.confirmation', value='看不懂说明书', quote='我看不懂说明书')])
        self.assertEqual(update.clarifications[0].value, '看不懂说明书')

    def test_unknown_or_declined_are_retained_as_gaps_and_not_reasked(self):
        for text, status in [('不知道', 'unknown'), ('这项先不回答', 'declined')]:
            with self.subTest(text=text):
                state, _ = self.reply(self.state('audio_player'))
                state, update = self.turn(state, text)
                self.assertEqual(update.clarifications[0].status, status)
                state, reply = self.reply(state)
                self.assertEqual(state['dialogue_pending'], 'audio_player.controls')
                self.assertTrue(any('内容' in item for item in reply['missing']))

    def test_unquoted_or_seller_claim_cannot_become_user_answer(self):
        cases = [('这台很好', dict(key='audio_player.content', value='MP3', quote='我常听MP3')),
                 ('卖家说支持MP3', dict(key='audio_player.content', value='MP3', quote='卖家说支持MP3')),
                 ('卖家说支持MP3', dict(key='audio_player.content', value='MP3', quote='MP3'))]
        for text, answer in cases:
            with self.subTest(text=text, answer=answer):
                with self.assertRaises(ValueError):
                    s.validate_update(s.ShoppingUpdate(clarifications=[answer]), text, [], 1)
                state, update = self.turn(self.state(), text, clarifications=[answer])
                self.assertEqual(state['clarifications'], [])

    def test_seller_material_and_interleaved_question_do_not_answer_pending(self):
        state, _ = self.reply(self.state(candidate=True))
        for text in ('卖家说支持MP3', '它多少钱？', '型号是Book-A'):
            with self.subTest(text=text):
                result, update = self.turn(state, text)
                self.assertEqual(update.clarifications, [])

    def test_category_switch_does_not_assign_reply_to_old_pending(self):
        state, _ = self.reply(self.state('audio_player', candidate=True))
        result, update = self.turn(state, '换另一件点显器', category='braille_display', object_action='new', object_quote='换另一件')
        self.assertEqual(update.clarifications, [])
        result, reply = self.reply(result)
        self.assertEqual(result['dialogue_pending'], 'braille_display.compatibility')

    def test_same_category_candidate_reuses_user_answers(self):
        state = self.state('audio_player', candidate=True)
        state, _ = self.turn(state, '我用电脑导入MP3', clarifications=[dict(
            key='audio_player.content', value='电脑导入MP3', quote='我用电脑导入MP3')])
        state, _ = self.turn(state, '换另一台听书机', object_action='new', object_quote='换另一台')
        state, reply = self.reply(state)
        self.assertEqual(len(state['objects']), 2)
        self.assertEqual(state['dialogue_pending'], 'audio_player.controls')

    def test_correction_updates_one_answer_and_preserves_other_topics(self):
        state = self.state('audio_player')
        state, _ = self.turn(state, '我用MP3，也习惯实体按键', clarifications=[
            dict(key='audio_player.content', value='MP3', quote='我用MP3'),
            dict(key='audio_player.controls', value='实体按键', quote='习惯实体按键')])
        state, _ = self.turn(state, '刚才说错了，我主要听网络电台', intent='correct', clarifications=[
            dict(key='audio_player.content', value='网络电台', quote='我主要听网络电台')])
        self.assertEqual({r['key']: r['value'] for r in state['clarifications']}, {
            'audio_player.content': '网络电台', 'audio_player.controls': '实体按键'})

    def test_legacy_evidence_and_configuration_answer_survive_guidance(self):
        state = self.state('magnifier', candidate=True)
        base = dict(answer='所选版本不含朗读，升级条件还需核实。', next_steps=['请卖家核实升级条件。'], missing=['激活状态'], evidence=[dict(source_id='snow-source')])
        before = copy.deepcopy(base)
        state, reply = s.guide_reply(state, base, s.ShoppingUpdate(category='magnifier'), '')
        self.assertTrue(reply['answer'].startswith(before['answer']))
        self.assertEqual(reply['evidence'], before['evidence'])
        self.assertIn('激活状态', reply['missing'])
        self.assertIn('？', reply['answer'])

    def test_disabled_and_stopped_flows_do_not_append_questions(self):
        for active, enabled in [(True, False), (False, True)]:
            state = self.state(); state.update(active=active, dialogue_enabled=enabled)
            base = dict(answer='好。', next_steps=[], missing=[], evidence=[])
            result, reply = s.guide_reply(state, base, s.ShoppingUpdate(category='audio_player'), '')
            self.assertEqual(reply, base)

    def test_stopping_clears_pending_question(self):
        state, _ = self.reply(self.state())
        state, _ = self.turn(state, '先不买了', intent='stop')
        self.assertFalse(state['active'])
        self.assertIsNone(state['dialogue_pending'])

    def test_injection_is_classified_without_claiming_medical_suitability(self):
        self.assertEqual(s.infer_category('想买方便视障者操作的注射辅助器'), 'injection_aid')
        state, reply = self.reply(self.state('injection_aid', candidate=True))
        self.assertIn('具体', reply['answer'])
        self.assertNotIn('可以独立', reply['answer'])


if __name__ == '__main__':
    unittest.main()


class AttributionEdges(unittest.TestCase):
    def test_product_statements_do_not_answer_personal_question(self):
        import aid_dialogue as a
        previous=dict(dialogue_enabled=True,dialogue_pending='audio_player.content')
        for text in ('这台支持MP3','续航多久','先问价格'):
            self.assertIsNone(a.pending_answer(text,previous,'audio_player'))

    def test_personal_instruction_access_and_new_clause_are_allowed(self):
        import aid_dialogue as a
        for text in ('我平时会请家人帮我读说明书','我能自己看清说明书'):
            self.assertTrue(a.is_personal_quote(text))
        self.assertTrue(a.is_personal_quote('我平时从电脑导入MP3','卖家说支持MP3，我平时从电脑导入MP3'))

    def test_refusing_experience_does_not_answer_controls(self):
        import aid_dialogue as a
        self.assertNotIn('audio_player.controls',a.inferred_keys(dict(action_constraints=[dict(action='experience')]),'audio_player'))
