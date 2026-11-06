"""Business-flow regressions; only the external extractor is controlled."""
import copy
import unittest

import shopping_service as shopping
from task_service import TaskService
from test_generic_shopping_tasks import Complete, extracted


class UnifiedNeedsTests(unittest.TestCase):
    def test_image_summary_is_omitted_without_losing_the_model_or_literal_details(self):
        refs = [dict(id='photo-1')]
        raw = shopping.ShoppingUpdate(category='magnifier', entry_mode='product', candidate_present=True,
            identity=dict(model='Snow 12', origin='image', quote='Snow 12', image_id='photo-1'),
            details=[dict(attribute='manual_page_content', value='第18页说明升级路径',
                          quote='Activate OCR and Text-to-speech Function', origin='user_image', image_id='photo-1'),
                     dict(attribute='language', value='English', quote='Language: English', origin='user_image', image_id='photo-1')])
        def prepare(images):
            update = shopping.normalize_update(raw, '帮我看图里的朗读配置', shopping.empty_shopping(), images)
            return shopping.validate_update(update, '帮我看图里的朗读配置', images, 1)
        verified = prepare(refs)
        self.assertEqual(verified.identity.model, 'Snow 12')
        self.assertEqual([d.value for d in verified.details], ['English'])
        with self.assertRaises(ValueError):
            prepare([])

    def state(self):
        state = shopping.empty_shopping()
        state.update(active=True, category='wearable', dialogue_enabled=True, entry_mode='product')
        state = shopping.apply_update(state, shopping.ShoppingUpdate(
            category='wearable', candidate_present=True, clarifications=[
                dict(key='wearable.task', value='辨认物品', quote='我主要用它辨认物品'),
                dict(key='wearable.controls', value='语音指令', quote='我习惯语音指令'),
                dict(key='wearable.context', value='每天佩戴两小时', quote='我每天佩戴两小时')]), 1)
        return shopping.apply_update(state, shopping.ShoppingUpdate(category='wearable',
            object_action='new', object_quote='另一件', candidate_present=True), 2)

    def test_comparison_uses_personal_topics_without_duplicate_need_extraction(self):
        state = self.state()
        before = copy.deepcopy(state)
        reply = shopping.decision_reply(state, True)
        self.assertIn('辨认物品', reply['answer'])
        self.assertIn('语音指令', str(reply))
        self.assertNotIn('两件候选共同的使用目标', reply['missing'])
        self.assertEqual(state, before, 'a decision must not rewrite the source records')

    def test_corrected_and_withdrawn_topics_do_not_leak_into_decision(self):
        state = self.state()
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='wearable',
            intent='correct', clarifications=[dict(key='wearable.task', value='读文字', quote='改为读文字')]), 3)
        self.assertIn('读文字', shopping.decision_reply(state, True)['answer'])
        self.assertNotIn('辨认物品', shopping.decision_reply(state, True)['answer'])
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='wearable', intent='correct',
            remove_ids=['clarification-wearable.task']), 4)
        self.assertIn('两件候选共同的使用目标', shopping.decision_reply(state, True)['missing'])

    def test_another_category_cannot_supply_the_current_task(self):
        state = self.state()
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='audio_player',
            object_action='replace', object_id='A', object_quote='替换第一件', candidate_present=True), 3)
        reply = shopping.decision_reply(state, False)
        self.assertNotIn('辨认物品', reply['answer'])

    def test_attribute_guidance_uses_confirmed_context(self):
        state = self.state()
        reply = dict(answer='目前还不能确认续航。', missing=['续航的明确说明'], next_steps=[], evidence=[])
        reply = shopping.guide_product_reply(state, reply, ['battery_life'])
        self.assertIn('两小时', reply['answer'])

    def test_cane_uses_general_product_materials_for_budget_and_conflicts(self):
        state = shopping.apply_update(shopping.empty_shopping(), shopping.ShoppingUpdate(
            category='cane', candidate_present=True,
            needs=[dict(key='budget', value='500元以内', quote='预算500元以内')],
            details=[dict(attribute='total_price', value='到手总价320元包邮', quote='材料写到手总价320元包邮', origin='user_text')]), 1)
        self.assertIn('预算以内', shopping.decision_reply(state, False)['answer'])
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='cane',
            details=[dict(attribute='total_price', value='到手总价620元包邮', quote='另一材料写到手总价620元包邮', origin='user_text')]), 2)
        reply = shopping.decision_reply(state, False)
        self.assertNotIn('预算以内', reply['answer'])
        self.assertTrue(any('冲突' in gap for gap in reply['missing']))

    def test_personal_operation_answer_detects_explicit_material_conflict(self):
        state = self.state()
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='wearable',
            seller_claims=[dict(attribute='operation', value='不支持语音指令',
                quote='卖家说不支持语音指令', origin='seller_text')]), 3)
        reply = shopping.decision_reply(state, True)
        self.assertTrue(any('第二件' in gap and '语音指令' in gap and '冲突' in gap for gap in reply['missing']))

    def test_cane_attribute_checks_all_material_sources(self):
        state = shopping.apply_update(shopping.empty_shopping(), shopping.ShoppingUpdate(category='cane',
            candidate_present=True, details=[dict(attribute='weight', value='净重300克',
                quote='说明写净重300克', origin='user_text')], seller_claims=[dict(attribute='weight',
                value='净重400克', quote='卖家说净重400克', origin='seller_text')]), 1)
        reply = shopping.render_reply(state, shopping.choose_next_action(state, 'weight', None), None)
        self.assertIn('300克', reply['answer'])
        self.assertIn('400克', reply['answer'])
        self.assertTrue(any('冲突' in gap for gap in reply['missing']))

    def test_stop_is_not_overridden_by_a_model_question_in_same_turn(self):
        state = self.state()
        state['active'] = False
        reply = dict(answer='好，这次先不选了。', missing=[], next_steps=[], evidence=[])
        _, result = shopping.guide_reply(state, reply, shopping.ShoppingUpdate(intent='stop'),
            '先不买了，这是什么型号也不用问了')
        self.assertEqual(result['answer'], '好，这次先不选了。')
        self.assertEqual(result['next_steps'], [])

    def test_newer_legacy_correction_wins_over_old_topic_answer(self):
        state = self.state()
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='wearable', intent='correct',
            needs=[dict(key='goal', value='读文字', quote='现在改为读文字')]), 3)
        reply = shopping.decision_reply(state, True)
        self.assertIn('读文字', reply['answer'])
        self.assertNotIn('辨认物品', str(reply))

    def test_cross_category_comparison_keeps_each_personal_context(self):
        state = self.state()
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='audio_player',
            object_action='replace', object_id='B', object_quote='替换第二件', clarifications=[
                dict(key='audio_player.content', value='听MP3小说', quote='我想听MP3小说'),
                dict(key='audio_player.context', value='连续听八小时', quote='我连续听八小时')]), 3)
        reply = shopping.decision_reply(state, True)
        first = next(step.split('；')[0] for step in reply['next_steps'] if '第一件' in step)
        self.assertIn('辨认物品', first)
        self.assertNotIn('八小时', first)
        self.assertIn('两件候选共同的使用目标', reply['missing'])
        base = dict(answer='续航尚未确认。', missing=['续航的明确说明'], next_steps=[], evidence=[],
                    guidance_object_id='A')
        guided = shopping.guide_product_reply(state, base, ['battery_life'])
        self.assertIn('两小时', guided['answer'])
        self.assertNotIn('八小时', guided['answer'])

    def test_withdrawing_topic_does_not_resurrect_older_duplicate_goal(self):
        state = self.state()
        state['needs'] = [dict(id='need-goal', key='goal', value='辨认物品', quote='我主要用它辨认物品', turn_revision=1)]
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='wearable', intent='correct',
            remove_ids=['clarification-wearable.task']), 3)
        self.assertNotIn('辨认物品', str(shopping.decision_reply(state, True)))

    def test_corrected_unknown_topic_no_longer_appears_as_missing(self):
        state = self.state()
        state['clarifications'][0].update(value='我不知道', quote='我不知道', status='unknown')
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='wearable', intent='correct',
            needs=[dict(key='goal', value='读文字', quote='改为读文字')]), 3)
        base = dict(answer='先整理条件。', next_steps=[], missing=[], evidence=[])
        _, reply = shopping.guide_reply(state, base, shopping.ShoppingUpdate(category='wearable'), '')
        self.assertFalse(any('目标任务尚未确认' in gap for gap in reply['missing']))

    def test_generic_withdrawal_survives_category_recognition(self):
        state = shopping.apply_update(shopping.empty_shopping(), shopping.ShoppingUpdate(category='unknown',
            candidate_present=False, needs=[dict(key='goal', value='辨认物品', quote='我想辨认物品')],
            clarifications=[dict(key='generic.task', value='辨认物品', quote='我想辨认物品')]), 1)
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='unknown', candidate_present=False,
            intent='correct', remove_ids=['clarification-generic.task']), 2)
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='wearable', candidate_present=True), 3)
        self.assertNotIn('辨认物品', str(shopping.decision_reply(state, False)))

    def test_superseded_generic_goal_cannot_complete_personal_topics(self):
        state = shopping.apply_update(shopping.empty_shopping(), shopping.ShoppingUpdate(category='audio_player',
            candidate_present=False, clarifications=[dict(key='generic.task', value='我想在家听MP3', quote='我想在家听MP3')]), 1)
        state.update(dialogue_enabled=True, entry_mode='needs')
        state = shopping.apply_update(state, shopping.ShoppingUpdate(category='audio_player', intent='correct',
            needs=[dict(key='goal', value='实体按键', quote='改为实体按键')]), 3)
        base = dict(answer='先整理条件。', next_steps=[], missing=[], evidence=[])
        current, reply = shopping.guide_reply(state, base, shopping.ShoppingUpdate(category='audio_player'), '')
        self.assertEqual(current['dialogue_pending'], 'audio_player.content')
        self.assertNotIn('可以据此', reply['answer'])


class FlowConvergenceTaskTests(unittest.IsolatedAsyncioTestCase):
    async def test_text_identity_alias_requires_actual_current_model_quote(self):
        from task_service import TaskError
        for text, accepted in [('第一件智能眼镜型号是Device-A。', True), ('这件是什么型号？', False)]:
            service = TaskService(Complete(extracted('wearable', candidate_present=True,
                identity=dict(model='Device-A', quote='第一件智能眼镜型号是Device-A。', origin='user_text'))))
            if accepted:
                result = await service.process_turn(dict(scene='aid', text=text))
                self.assertEqual(result['state']['shopping']['objects'][0]['identity']['origin'], 'user')
            else:
                with self.assertRaises(TaskError):
                    await service.process_turn(dict(scene='aid', text=text))

    async def test_seller_origin_alias_requires_current_attributed_quote(self):
        for text, accepted in [('这件智能眼镜，卖家说支持语音指令', True),
                               ('这件智能眼镜，我想要语音指令', False),
                               ('这件智能眼镜，如果卖家说支持语音指令呢？', False)]:
            complete = Complete(extracted('wearable', candidate_present=True, seller_claims=[
                dict(attribute='operation', value='支持语音指令', quote='卖家说支持语音指令', origin='user_text')]))
            service = TaskService(complete)
            if accepted:
                result = await service.process_turn(dict(scene='aid', text=text))
                self.assertEqual(result['state']['shopping']['objects'][0]['seller_claims'][0]['origin'], 'seller_text')
                self.assertEqual(result['evidence'], [])
            else:
                from task_service import TaskError
                with self.assertRaises(TaskError):
                    await service.process_turn(dict(scene='aid', text=text))

    async def test_complete_needs_product_comparison_correction_and_stop_flow(self):
        complete = Complete(extracted('wearable', entry_mode='needs', candidate_present=False,
            clarifications=[dict(key=key, value=value, quote=value) for key, value in [
                ('wearable.task', '我主要用它辨认物品'), ('wearable.controls', '我需要语音指令'),
                ('wearable.context', '我每天佩戴两小时')]],
            needs=[dict(key='budget', value='500元以内', quote='预算500元以内')]),
            extracted('wearable', entry_mode='product', candidate_present=True,
                identity=dict(model='Device-A', quote='Device-A', origin='user'), seller_claims=[
                    dict(attribute='operation', value='支持语音指令', quote='卖家说支持语音指令', origin='seller_text')]),
            extracted('wearable', entry_mode='product', candidate_present=True, object_action='new', object_quote='另一件',
                identity=dict(model='Device-B', quote='Device-B', origin='user'), seller_claims=[
                    dict(attribute='operation', value='不支持语音指令', quote='卖家说不支持语音指令', origin='seller_text')]),
            extracted('wearable', entry_mode='product', intent='compare'))
        service = TaskService(complete)
        state = None
        for text in ['我主要用它辨认物品，我需要语音指令，我每天佩戴两小时，预算500元以内',
                     '第一件智能眼镜型号Device-A，卖家说支持语音指令',
                     '另一件智能眼镜型号Device-B，卖家说不支持语音指令', '按我的需求比较这两件']:
            result = await service.process_turn(dict(scene='aid', text=text, state=state))
            state = result['state']
        self.assertEqual(len(state['shopping']['objects']), 2)
        self.assertIn('语音指令', result['answer'])
        self.assertTrue(any('第二件' in gap and '冲突' in gap for gap in result['missing']))
        self.assertEqual(result['evidence'], [], 'synthetic models must not borrow official sources')
        old_claim = state['shopping']['objects'][1]['seller_claims'][0]['id']
        complete.replies.append(extracted('wearable', entry_mode='product', intent='correct', remove_ids=[old_claim],
            correction_quote='更正第二件', seller_claims=[dict(attribute='operation', value='支持语音指令',
                quote='第二件的卖家说支持语音指令', origin='seller_text', object_id='B')]))
        result = await service.process_turn(dict(scene='aid', state=state,
            text='更正第二件，之前的说法作废，第二件的卖家说支持语音指令'))
        self.assertNotIn('需求冲突', result['answer'])
        complete.replies.append(extracted('wearable', entry_mode='needs', candidate_present=False))
        result = await service.process_turn(dict(scene='aid', state=result['state'], text='先不看商品，继续梳理需求'))
        self.assertEqual(len(result['state']['shopping']['objects']), 2)
        self.assertNotIn('Device-', result['answer'])
        result = await service.process_turn(dict(scene='aid', state=result['state'], text='先不买了。'))
        self.assertFalse(result['state']['shopping']['active'])
        self.assertEqual(result['meta']['llm_calls'], 0)

    async def test_magnifier_configuration_material_keeps_verbatim_quote(self):
        service = TaskService(Complete(
            extracted('magnifier', candidate_present=True, entry_mode='product',
                identity=dict(model='Snow 12', origin='user', quote='Snow 12')),
            extracted('magnifier', candidate_present=True, entry_mode='product', details=[
                dict(attribute='sale_configuration', value='不含OCR和文字转语音功能的版本',
                     quote='我选的是不含朗读版', origin='user_text')],
                legacy=dict(facts=[dict(key='sale_configuration', value='不含OCR和文字转语音功能的版本',
                    quote='我选的是不含朗读版', origin='user', subject='Snow 12')]))))
        first = await service.process_turn(dict(scene='aid', text='想买Snow 12，到手能朗读吗'))
        result = await service.process_turn(dict(scene='aid', state=first['state'], text='我选的是不含朗读版'))
        self.assertIn('不含朗读版', str(result['state']['shopping']['objects'][0]['details']))
        self.assertIn('所选', result['answer'])

    async def test_magnifier_needs_turn_does_not_reverify_retained_product(self):
        service = TaskService(Complete(
            extracted('magnifier', candidate_present=True, entry_mode='product',
                identity=dict(model='Snow 12', origin='user', quote='Snow 12')),
            extracted('magnifier', candidate_present=True, entry_mode='needs',
                needs=[dict(key='goal', value='想看12英寸屏幕', quote='我想看12英寸屏幕')],
                legacy=dict(facts=[dict(key='screen_size', value=12, unit='inch', origin='user',
                    quote='12英寸', subject='Snow 12')]))))
        first = await service.process_turn(dict(scene='aid', text='想买Snow 12，到手能朗读吗'))
        before = copy.deepcopy(first['state']['shopping']['objects'][0])
        result = await service.process_turn(dict(scene='aid', state=first['state'],
            text='先不看这款，先理清需求。我想看12英寸屏幕'))
        self.assertEqual(result['state']['shopping']['objects'][0], before)
        self.assertEqual(result['evidence'], [])
        self.assertNotIn('Snow 12', result['answer'])

    async def test_all_entry_hints_use_the_same_personal_question(self):
        answers = []
        for hint in [{}, dict(scene='aid'), dict(shopping_entry='needs')]:
            service = TaskService(Complete(extracted('cane', candidate_present=False, entry_mode='needs')))
            result = await service.process_turn(dict(text='想买一根盲杖', **hint))
            answers.append(result['answer'])
        self.assertEqual(len(set(answers)), 1)

    async def test_unknown_topics_do_not_claim_conditions_are_ready(self):
        for status in ['unknown', 'declined']:
            value = '我不知道' if status == 'unknown' else '暂时不想回答'
            service = TaskService(Complete(extracted('wearable', candidate_present=False, entry_mode='needs',
                clarifications=[dict(key=k, value=value, quote=value, status=status) for k in
                    ['wearable.task', 'wearable.controls', 'wearable.context']])))
            result = await service.process_turn(dict(scene='aid', text='想买智能眼镜，' + value))
            self.assertNotIn('可以据此', result['answer'])
            self.assertTrue(result['missing'])
            self.assertIsNone(result['state']['shopping']['dialogue_pending'])

    async def test_two_candidate_summary_does_not_invite_a_third(self):
        service = TaskService(Complete(extracted('wearable', candidate_present=True),
            extracted('wearable', candidate_present=True, object_action='new', object_quote='另一件'),
            extracted('wearable', intent='compare', clarifications=[
                dict(key=k, value='我不知道', quote='我不知道', status='unknown') for k in
                ['wearable.task', 'wearable.controls', 'wearable.context']])))
        first = await service.process_turn(dict(scene='aid', text='这件智能眼镜怎么样'))
        second = await service.process_turn(dict(scene='aid', state=first['state'], text='另一件智能眼镜'))
        result = await service.process_turn(dict(scene='aid', state=second['state'], text='我不知道，先比较两件'))
        self.assertFalse(any('添加另一件' in step for step in result['next_steps']))


if __name__ == '__main__':
    unittest.main()
