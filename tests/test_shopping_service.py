"""Behavioral coverage for task-local shopping, not live-model accuracy."""
import copy
import importlib.util
import unittest


def module():
    spec = importlib.util.find_spec('shopping_service')
    assert spec is not None, 'shopping_service implementation is missing'
    import shopping_service
    return shopping_service


def update(**kwargs):
    return module().ShoppingUpdate.model_validate(kwargs)


class ShoppingStateTests(unittest.TestCase):
    def apply(self, state, text, **changes):
        m = module()
        patch = m.validate_update(update(**changes), text, [], 1)
        return m.apply_update(state, patch, 1)

    def test_constraints_and_needs_survive_object_switch(self):
        m = module()
        original = m.empty_shopping()
        first = self.apply(original, '想要结实的盲杖，不方便双手折叠',
            needs=[dict(key='goal', value='结实', quote='想要结实的盲杖')],
            constraints=[dict(action='fold_two_hands', reason='inconvenient', quote='不方便双手折叠')])
        second = self.apply(first, '现在换另一根', object_action='new', object_quote='换另一根')
        self.assertEqual(second['current_object_id'], 'B')
        self.assertEqual(second['needs'][0]['value'], '结实')
        self.assertEqual(second['action_constraints'][0]['action'], 'fold_two_hands')
        self.assertFalse(original['active'], 'merge must not mutate its input')

    def test_experiences_belong_to_individual_objects(self):
        m = module()
        a = self.apply(m.empty_shopping(), '重但握着舒服', experiences=[
            dict(dimension='weight_feel', value='重', quote='重'),
            dict(dimension='grip_comfort', value='舒服', quote='握着舒服')])
        b = self.apply(a, '另一根比较轻', object_action='new', object_quote='另一根',
            experiences=[dict(dimension='weight_feel', value='轻', quote='比较轻')])
        self.assertEqual([e['value'] for e in b['objects'][0]['experiences']], ['重', '舒服'])
        self.assertEqual(b['objects'][1]['experiences'][0]['value'], '轻')
        self.assertNotIn('weight', b['objects'][0])

    def test_explicit_correction_removes_only_target(self):
        m = module()
        a = self.apply(m.empty_shopping(), '不方便握持，预算五百',
            needs=[dict(key='budget', value='五百', quote='预算五百')],
            constraints=[dict(action='hold', reason='inconvenient', quote='不方便握持')])
        corrected = self.apply(a, '刚才说错了，现在可以握持', intent='correct',
            remove_ids=[a['action_constraints'][0]['id']], correction_quote='刚才说错了，现在可以握持')
        self.assertEqual(corrected['action_constraints'], [])
        self.assertEqual(corrected['needs'][0]['value'], '五百')

    def test_unquoted_constraint_cannot_be_saved(self):
        m = module()
        with self.assertRaises(ValueError):
            self.apply(m.empty_shopping(), '我想看看', constraints=[dict(
                action='hold', reason='unable', quote='不能握持')])

    def test_ambiguous_correction_keeps_previous_state(self):
        m = module()
        a = self.apply(m.empty_shopping(), '感觉重', experiences=[dict(
            dimension='weight_feel', value='重', quote='感觉重')])
        b = self.apply(a, '刚才说错了', intent='correct', correction_quote='刚才说错了')
        self.assertEqual(b['objects'], a['objects'])
        self.assertIsNotNone(b['pending_question_key'])

    def test_nonshopping_tasks_do_not_enter_consultation(self):
        m = module()
        for text in ['盲杖能带上高铁吗', 'Snow 12屏幕多大', '朗读这张说明书', '看看杯子是什么颜色']:
            self.assertFalse(m.is_shopping_turn(text, None), text)
        self.assertTrue(m.is_shopping_turn('想买结实一点的盲杖', None))
        self.assertTrue(m.is_shopping_turn('这根盲杖可以伸缩吗', None))
        self.assertTrue(m.is_shopping_turn('不方便握持', {'active': True}))


class ShoppingReplyTests(unittest.TestCase):
    def reply(self, text, state=None, **changes):
        m = module()
        self.assertTrue(hasattr(m, 'choose_next_action'), 'shopping policy is missing')
        patch = m.validate_update(update(**changes), text, [], 1)
        state = m.apply_update(state or m.empty_shopping(), patch, 1)
        state['dialogue_enabled'] = True
        action = m.choose_next_action(state, patch.question_attribute, None)
        return m.guide_reply(state, m.render_reply(state, action, None), patch, text)[1], state

    def test_open_sturdiness_asks_one_relevant_question(self):
        result, state = self.reply('想要结实的盲杖', needs=[dict(key='goal', value='结实', quote='想要结实的盲杖')])
        self.assertIn('接头', result['answer'])
        self.assertLessEqual(result['answer'].count('？'), 1)
        self.assertNotIn('预算', result['answer'])

    def test_declined_touch_uses_information_without_new_touch_instruction(self):
        result, state = self.reply('不能握持，我想买结实的盲杖',
            needs=[dict(key='goal', value='结实', quote='想买结实的盲杖')],
            constraints=[dict(action='hold', reason='unable', quote='不能握持')])
        for forbidden in ('握一下', '握持一下', '试握', '家人', '病情'):
            self.assertNotIn(forbidden, result['answer'])
        self.assertTrue(result['answer'])

    def test_known_attributes_are_definite_and_unknown_is_not_negative(self):
        m = module()
        self.assertTrue(hasattr(m, 'render_reply'), 'shopping reply is missing')
        state = m.apply_update(m.empty_shopping(), update(), 1)
        positive = dict(status='supported', value=True, unit='', product_id='fixture', evidence=[])
        action = m.choose_next_action(state, 'telescopic', positive)
        self.assertIn('可以伸缩', m.render_reply(state, action, positive)['answer'])
        negative = dict(positive, status='unsupported', value=False)
        self.assertIn('不支持伸缩', m.render_reply(state, action, negative)['answer'])
        unknown = dict(positive, status='unknown', value=None)
        answer = m.render_reply(state, m.choose_next_action(state, 'telescopic', unknown), unknown)['answer']
        self.assertIn('不能确认', answer)
        self.assertNotIn('不支持伸缩', answer)

    def test_feedback_is_used_without_durability_promise(self):
        result, state = self.reply('重但握着舒服', experiences=[
            dict(dimension='weight_feel', value='重', quote='重'),
            dict(dimension='grip_comfort', value='舒服', quote='握着舒服')])
        self.assertIn('重', result['answer'])
        self.assertIn('舒服', result['answer'])
        self.assertNotIn('保证耐用', result['answer'])

    def test_stop_finishes_without_sale_pressure(self):
        result, state = self.reply('算了，不买了', intent='stop')
        self.assertFalse(state['active'])
        self.assertEqual(result['next_steps'], [])
        self.assertNotIn('推荐', result['answer'])


class ShoppingGuardTests(unittest.TestCase):
    def test_positive_ability_is_not_a_constraint(self):
        m = module()
        with self.assertRaises(ValueError):
            m.validate_update(update(constraints=[dict(action='hold', reason='unable', quote='可以握持')]),
                              '可以握持', [], 1)

    def test_versioned_identity_does_not_use_unversioned_catalogue(self):
        m = module()
        self.assertIn('version', m.Identity.model_fields)
        identity = m.Identity(model='PAS', quote='PAS改款', origin='user', version='改款').model_dump()
        from pathlib import Path
        import json
        root = Path(__file__).resolve().parents[1]
        sources = {s['id']: s for s in json.loads((root / 'data/sources.json').read_text())}
        products = m.load_products(root / 'data/aid-products.json', sources)
        self.assertEqual(m.attribute_result(identity, 'foldable', products, sources)['status'], 'unknown')

    def test_identity_provenance_survives_an_imageless_followup(self):
        m = module()
        state = m.apply_update(m.empty_shopping(), update(identity=dict(
            model='PAS', quote='PAS', origin='image', image_id='photo-1')), 1)
        state = m.refresh_images(state, [{'id': 'photo-1', 'digest': 'first'}])
        state = m.refresh_images(state, [])
        state = m.refresh_images(state, [{'id': 'photo-1', 'digest': 'replacement'}])
        self.assertIsNone(state['objects'][0]['identity'])


class ModelExtractionBoundaryTests(unittest.TestCase):
    def test_model_extra_limitation_cannot_discard_real_feedback(self):
        m=module()
        self.assertTrue(hasattr(m,'normalize_update'))
        patch=m.normalize_update(update(intent='feedback',constraints=[dict(action='hold',reason='inconvenient',quote='拿起来有点重')],
            experiences=[dict(dimension='weight_feel',value='重',quote='拿起来有点重')]),'拿起来有点重',m.empty_shopping())
        self.assertEqual(patch.constraints,[])
        self.assertEqual(patch.experiences[0].value,'重')

    def test_literal_switch_fills_missing_quote_without_inventing_switch(self):
        m=module()
        self.assertTrue(hasattr(m,'normalize_update'))
        patch=m.normalize_update(update(object_action='new'),'另一根拿着比较轻',{'objects':[{'id':'A'}]})
        self.assertEqual(patch.object_quote,'另一根')

    def test_explicit_attribute_question_survives_consult_intent(self):
        m=module()
        self.assertTrue(hasattr(m,'normalize_update'))
        for text,want in [('想买的盲杖没有型号，是不是有智能功能','smart_features'),('没有标签的盲杖，能确定伸缩功能吗','telescopic')]:
            self.assertEqual(m.normalize_update(update(),text,m.empty_shopping()).question_attribute,want)

    def test_standard_handle_is_a_known_scope_not_an_unmatched_revision(self):
        from pathlib import Path
        import json
        m=module();root=Path(__file__).resolve().parents[1]
        sources={s['id']:s for s in json.loads((root/'data/sources.json').read_text())}
        products=m.load_products(root/'data/aid-products.json',sources)
        self.assertEqual(m.attribute_result(dict(model='PAS',version='Standard handle'), 'foldable',products,sources)['status'],'supported')

    def test_color_observation_does_not_require_printed_text(self):
        patch=update(observations=[dict(attribute='color',value='白色和红色',image_id='photo-1')])
        module().validate_update(patch,'盲杖什么颜色',[{'id':'photo-1'}],1)

    def test_durable_purchase_and_verified_history_are_not_lost(self):
        m=module()
        self.assertTrue(m.is_shopping_turn('我想要耐用的盲杖，不愿试握',None))
        old=m.apply_update(m.empty_shopping(),update(needs=[dict(key='pain_point',value='不知道型号',quote='不知道型号')]),1)
        patch=m.normalize_update(update(intent='attribute',question_attribute='telescopic',
            needs=[dict(key='pain_point',value='不知道型号',quote='不知道型号')],
            object_action='new',object_quote='换另一根'),'先根据现有信息比较',old)
        self.assertEqual(patch.needs,[])
        self.assertEqual(patch.object_action,'keep')
        self.assertEqual(patch.intent,'compare')
        self.assertIsNone(patch.question_attribute)

class ShoppingDecisionTests(unittest.TestCase):
    def comparison(self, priority):
        m=module();state=m.empty_shopping()
        state=m.apply_update(state,update(needs=[dict(key='priority',value=priority,quote=priority)],
            experiences=[dict(dimension='weight_feel',value='重',quote='重')]),1)
        state=m.apply_update(state,update(object_action='new',object_quote='另一根',
            experiences=[dict(dimension='weight_feel',value='轻',quote='轻')]),2)
        return m,state

    def test_priority_changes_conditional_choice_without_inventing_durability(self):
        m,light=self.comparison('轻便')
        result=m.render_reply(light,dict(kind='decision',compare=True,key=None),None)
        self.assertIn('第二根',result['answer'])
        self.assertIn('优先继续了解',result['answer'])
        self.assertIn('手感',result['answer'])
        m,strong=self.comparison('耐用')
        result=m.render_reply(strong,dict(kind='decision',compare=True,key=None),None)
        self.assertNotIn('优先继续了解',result['answer'])
        self.assertIn('耐用',result['answer'])
        self.assertIn('不能',result['answer'])

    def test_corrected_experience_changes_choice_and_keeps_stable_names(self):
        m,state=self.comparison('轻便')
        state=m.apply_update(state,update(intent='correct',remove_ids=['experience-A-weight_feel','experience-B-weight_feel'],
            experiences=[dict(object_id='A',dimension='weight_feel',value='轻',quote='轻'),
                         dict(object_id='B',dimension='weight_feel',value='重',quote='重')]),3)
        state=m.apply_update(state,update(object_action='select',object_id='A',object_quote='第一根'),4)
        result=m.render_reply(state,dict(kind='decision',compare=True,key=None),None)
        self.assertIn('第一根',result['answer'])
        self.assertIn('第一根更符合',result['answer'])
        self.assertNotIn('第二根更符合',result['answer'])

    def test_no_experience_or_negative_lightness_never_ranks_candidates(self):
        m,state=self.comparison('轻便')
        state['objects'][1]['experiences'][0]['value']='并不轻'
        result=m.render_reply(state,dict(kind='decision',compare=True,key=None),None)
        self.assertNotIn('优先继续了解',result['answer'])
        for obj in state['objects']: obj['experiences']=[]
        result=m.render_reply(state,dict(kind='decision',compare=True,key=None),None)
        self.assertNotIn('优先继续了解',result['answer'])
        self.assertIn('问卖家',result['next_steps'][0])

class ShoppingSemanticBoundaryTests(unittest.TestCase):
    def test_instruction_to_use_information_is_not_product_usage(self):
        m=module()
        patch=m.normalize_update(update(needs=[dict(key='usage',value='先用现有信息',quote='先用现有信息')]),
            '我不方便握持，先用现有信息',m.empty_shopping())
        self.assertEqual(patch.needs,[])

    def test_actual_daily_usage_is_kept(self):
        m=module()
        patch=m.normalize_update(update(needs=[dict(key='usage',value='每天半小时',quote='每天半小时')]),
            '每天半小时，先用现有资料',m.empty_shopping())
        self.assertEqual(patch.needs[0].value,'每天半小时')
