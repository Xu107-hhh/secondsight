"""Shared shopping behavior; product materials are fixtures, not verified specs."""
import copy
import json
import tempfile
import unittest
from pathlib import Path

import shopping_service as s


class GenericShoppingTests(unittest.TestCase):
    def apply(self, text, state=None, images=None, **fields):
        self.assertIn('candidate_present', s.ShoppingUpdate.model_fields)
        patch = s.ShoppingUpdate.model_validate(fields)
        patch = s.normalize_update(patch, text, state or s.empty_shopping(), images or [])
        patch = s.validate_update(patch, text, images or [], 1)
        return s.apply_update(state or s.empty_shopping(), patch, 1, image_refs=images or [])

    def reply(self, state):
        state = dict(state, dialogue_enabled=True)
        base = s.render_reply(state, s.choose_next_action(state, None, None), None)
        return s.guide_reply(state, base, s.ShoppingUpdate(category=state['category']), '')[1]

    def test_need_without_product_does_not_create_candidate(self):
        state = self.apply('想买听书机，在家听小说', category='audio_player', candidate_present=False,
            needs=[dict(key='goal', value='在家听小说', quote='在家听小说')])
        self.assertEqual(state['objects'], [])
        self.assertIsNone(state['current_object_id'])
        answer = self.reply(state)
        self.assertIn('听小说', answer['answer'])
        self.assertNotIn('接头', str(answer))
        self.assertTrue(answer['next_steps'])

    def test_no_candidate_stop_and_correction_remain_safe(self):
        state = self.apply('想买点显器', category='braille_display', candidate_present=False)
        corrected = self.apply('刚才说错了', state, category='braille_display', intent='correct', correction_quote='刚才说错了')
        self.assertIn('更正', self.reply(corrected)['answer'])
        self.assertEqual(corrected['objects'], [])
        self.assertIsNone(corrected['current_object_id'])
        stopped = self.apply('先不买了', state, category='braille_display', intent='stop')
        self.assertFalse(stopped['active'])
        self.assertEqual(self.reply(stopped)['next_steps'], [])

    def test_material_can_answer_unknown_product_without_official_citation(self):
        state = self.apply('这台听书机，卖家说支持中文朗读', category='audio_player', candidate_present=True,
            details=[dict(attribute='中文朗读', value='支持中文朗读', quote='卖家说支持中文朗读', origin='seller_text')])
        answer = s.decision_reply(state, False)
        self.assertIn('卖家', answer['answer'])
        self.assertIn('支持中文朗读', answer['answer'])
        self.assertIn('核实', str(answer))
        self.assertEqual(answer['evidence'], [])
        self.assertNotIn('接头', str(answer))

    def test_unquoted_material_and_omitted_price_caveat_are_rejected(self):
        self.assertIn('details', s.ShoppingUpdate.model_fields)
        for detail in [dict(attribute='朗读', value='支持', quote='卖家说支持', origin='seller_text'),
                       dict(attribute='到手价', value='320元', quote='卖家说约320元，运费另算', origin='seller_text')]:
            text = '卖家说约320元，运费另算'
            with self.assertRaises(ValueError):
                patch = s.ShoppingUpdate(details=[detail])
                s.validate_update(patch, text, [], 1)

    def test_material_image_replacement_revokes_only_its_claim(self):
        image = dict(id='one', digest='old')
        state = self.apply('这台点显器资料图', images=[image], category='braille_display', candidate_present=True,
            details=[dict(attribute='接口', value='USB接口', quote='USB接口', origin='user_image', image_id='one')])
        for images in [[], [dict(id='one', digest='new')]]:
            changed = s.refresh_images(state, images)
            self.assertEqual(changed['objects'][0]['details'], [])
        self.assertEqual(len(s.refresh_images(state, [image])['objects'][0]['details']), 1)

    def test_candidates_have_independent_categories_and_explicit_replacement(self):
        first = self.apply(
            '这台听书机按键难找', category='audio_player', candidate_present=True,
            experiences=[dict(dimension='controls', value='按键难找', quote='按键难找')])
        second = self.apply('另一件是智能眼镜', first, category='wearable', candidate_present=True,
            object_action='new', object_quote='另一件')
        self.assertEqual([o['category'] for o in second['objects']], ['audio_player', 'wearable'])
        replaced = self.apply('把第一件替换为这台点显器', second, category='braille_display', candidate_present=True,
            object_action='replace', object_id='A', object_quote='把第一件替换为这台点显器')
        self.assertEqual(len(replaced['objects']), 2)
        self.assertEqual(replaced['objects'][0]['category'], 'braille_display')
        self.assertEqual(replaced['objects'][0]['experiences'], [])
        self.assertEqual(replaced['objects'][1]['category'], 'wearable')

    def test_cross_category_comparison_uses_goal_not_weight_ranking(self):
        state = self.apply(
            '这台听书机重，想听纸质书，优先轻便', category='audio_player', candidate_present=True,
            needs=[dict(key='goal', value='听纸质书', quote='想听纸质书'), dict(key='priority', value='轻便', quote='优先轻便')],
            experiences=[dict(dimension='weight_feel', value='重', quote='重')])
        state = self.apply('另一件是智能眼镜，轻', state, category='wearable', candidate_present=True,
            object_action='new', object_quote='另一件', experiences=[dict(dimension='weight_feel', value='轻', quote='轻')])
        answer = s.decision_reply(state, True)
        self.assertIn('听纸质书', str(answer))
        self.assertNotIn('优先继续了解', answer['answer'])
        self.assertNotIn('第二根', answer['answer'])
        self.assertIn('不同品类', answer['answer'])

    def test_generic_material_correction_does_not_remove_other_candidate(self):
        state = self.apply('这台听书机，卖家说支持中文', category='audio_player', candidate_present=True,
            details=[dict(attribute='语言', value='支持中文', quote='卖家说支持中文', origin='seller_text')])
        ident = state['objects'][0]['details'][0]['id']
        state = self.apply('另一台听书机', state, category='audio_player', object_action='new', object_quote='另一台', candidate_present=True)
        state = self.apply('更正，撤回第一件的语言说明', state, intent='correct', remove_ids=[ident], correction_quote='更正，撤回第一件的语言说明')
        self.assertEqual(state['objects'][0]['details'], [])
        self.assertEqual(len(state['objects']), 2)

    def test_catalogue_capacity_is_independent_of_candidate_limit(self):
        rows = json.loads(Path('data/aid-products.json').read_text())
        third = copy.deepcopy(rows[0]); third['id'] = 'fixture-only'; third['model'] = 'Fixture'
        third['aliases'] = ['Fixture']; third['attributes'] = {'weight': dict(status='unknown', value=None)}
        rows.append(third)
        sources = {r['id']: r for r in json.loads(Path('data/sources.json').read_text())}
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / 'catalogue.json'; path.write_text(json.dumps(rows))
            try:
                products = s.load_products(path, sources)
            except ValueError as error:
                self.fail('A third registered product must not hit the two-candidate limit: ' + str(error))
        self.assertEqual(s.attribute_result(dict(model='Fixture'), 'weight', products, sources)['status'], 'unknown')

    def test_other_aid_routes_and_travel_use_case_does_not_end_shopping(self):
        self.assertTrue(hasattr(s, 'infer_category'))
        for text, category in [('想买听书机', 'audio_player'), ('选盲文点显器', 'braille_display'), ('想买智能眼镜', 'wearable')]:
            self.assertEqual(s.infer_category(text), category)
            self.assertTrue(s.is_shopping_turn(text, None, scene='aid'))
        self.assertTrue(s.is_shopping_turn('坐火车时听书，想选方便操作的听书机', None, scene='aid'))
        self.assertFalse(s.is_shopping_turn('盲杖能带上高铁吗', {'active': True}, scene='aid'))
        self.assertFalse(s.is_shopping_turn('看看杯子是什么颜色', {'active': True}, scene='aid'))

    def test_normalize_distinguishes_need_from_explicit_candidate(self):
        self.assertIn('candidate_present', s.ShoppingUpdate.model_fields)
        for text, expected in [('想买一台听书机', False), ('这台听书机怎么样', True)]:
            patch = s.normalize_update(s.ShoppingUpdate(category='audio_player'), text, s.empty_shopping())
            state = s.apply_update(s.empty_shopping(), patch, 1)
            self.assertEqual(bool(state['objects']), expected)

    def test_generic_limits_are_reflected_without_pressuring_user_to_try(self):
        state = self.apply('这台智能眼镜，我不想试用，想读路牌', category='wearable', candidate_present=True,
            needs=[dict(key='goal', value='读路牌', quote='想读路牌')],
            constraints=[dict(action='experience', reason='unwilling', quote='不想试用')])
        answer = s.decision_reply(state, False)
        self.assertIn('读路牌', str(answer))
        self.assertNotIn('先试用', str(answer))
        self.assertNotIn('接头', str(answer))

    def test_aid_scene_allows_unclassified_candidate_and_material_questions(self):
        for text in ['', '整理这台的商品信息', '这个是什么功能', '我还没有候选']:
            self.assertTrue(s.is_shopping_turn(text, None, scene='aid'), text)
        self.assertEqual(s.infer_category('想买助视眼镜'), 'wearable')

    def test_same_model_name_in_another_category_cannot_borrow_cane_specs(self):
        import inspect
        self.assertIn('category', inspect.signature(s.attribute_result).parameters)
        sources = {r['id']: r for r in json.loads(Path('data/sources.json').read_text())}
        products = s.load_products('data/aid-products.json', sources)
        result = s.attribute_result(dict(model='PAS'), 'foldable', products, sources, category='wearable')
        self.assertEqual(result['status'], 'unknown')
        self.assertEqual(result['evidence'], [])

    def test_conflicting_generic_attribute_answer_retains_missing_item(self):
        state = self.apply('这台听书机，卖家说支持中文，卖家说仅英语', category='audio_player', candidate_present=True,
            details=[dict(attribute='language', value='支持中文', quote='卖家说支持中文', origin='seller_text'),
                     dict(attribute='language', value='仅英语', quote='卖家说仅英语', origin='seller_text')])
        answer = s.render_reply(state, s.choose_next_action(state, 'language', None), None)
        self.assertIn('冲突', str(answer['missing']))
        self.assertTrue(answer['next_steps'])

    def test_generic_price_from_user_material_is_not_called_seller_confirmed(self):
        state = self.apply('这台听书机预算500元以内，资料上写到手总价320元包邮', category='audio_player', candidate_present=True,
            needs=[dict(key='budget', value='500元以内', quote='预算500元以内')],
            details=[dict(attribute='total_price', value='到手总价320元包邮', quote='资料上写到手总价320元包邮', origin='user_text')])
        answer = s.decision_reply(state, False)
        self.assertIn('预算以内', answer['answer'])
        self.assertIn('你提供的文字材料', answer['answer'])
        self.assertNotIn('卖家确认', answer['answer'])

    def test_recovered_literal_model_creates_candidate_after_normalization(self):
        state = self.apply('想买PAS盲杖，它能折起来吗', category='cane')
        self.assertEqual(state['objects'][0]['identity']['model'], 'PAS')

    def test_sturdiness_goal_can_be_clarified_without_a_candidate(self):
        state = self.apply('想买结实的盲杖', category='cane', candidate_present=False,
            needs=[dict(key='goal', value='结实', quote='想买结实的盲杖')])
        self.assertEqual(state['objects'], [])
        self.assertIn('接头', self.reply(state)['answer'])

    def test_explicit_cross_category_switch_cannot_mix_product_materials(self):
        state = self.apply('这台听书机按键难找', category='audio_player', candidate_present=True,
            experiences=[dict(dimension='controls', value='按键难找', quote='按键难找')])
        state = self.apply('换成这副智能眼镜，卖家说支持中文', state, category='wearable', candidate_present=True,
            details=[dict(attribute='语言', value='支持中文', quote='卖家说支持中文', origin='seller_text')])
        self.assertEqual([o['category'] for o in state['objects']], ['audio_player', 'wearable'])
        self.assertEqual(state['objects'][0]['details'], [])
        self.assertEqual(state['objects'][1]['experiences'], [])

    def test_travel_assistance_exits_but_travel_usage_keeps_shopping(self):
        for text in ['坐公交需要什么协助', '坐地铁如何预约协助', '机场有哪些规定', '步行能否给我导航']:
            self.assertFalse(s.is_shopping_turn(text, {'active': True}, scene='aid'), text)
        for text in ['想买在地铁听书用的听书机', '坐火车时听书']:
            self.assertTrue(s.is_shopping_turn(text, {'active': True}, scene='aid'), text)

    def test_comparison_identifies_material_for_priority_and_other_candidate_gap(self):
        state = self.apply('这台听书机，优先USB导入，卖家说支持USB导入', category='audio_player', candidate_present=True,
            needs=[dict(key='priority', value='USB导入', quote='优先USB导入')],
            details=[dict(attribute='导入方式', value='支持USB导入', quote='卖家说支持USB导入', origin='seller_text')])
        state = self.apply('另一台听书机，卖家说仅联网下载', state, category='audio_player', candidate_present=True,
            object_action='new', object_quote='另一台',
            details=[dict(attribute='导入方式', value='仅联网下载', quote='卖家说仅联网下载', origin='seller_text')])
        answer = s.decision_reply(state, True)
        self.assertIn('第一件的材料涉及你的优先项“USB导入”', answer['answer'])
        self.assertIn('第二件的“USB导入”仍待核实', answer['answer'])
        self.assertNotIn('第二件不支持', answer['answer'])
        self.assertIn('第二件的USB导入', str(answer['missing']))

    def test_explicit_negative_priority_is_a_conflict_not_merely_present_material(self):
        state = self.apply('这台听书机，优先USB导入，卖家说不支持USB导入', category='audio_player', candidate_present=True,
            needs=[dict(key='priority', value='USB导入', quote='优先USB导入')],
            details=[dict(attribute='导入方式', value='不支持USB导入', quote='卖家说不支持USB导入', origin='seller_text')])
        answer = s.decision_reply(state, False)
        self.assertIn('与“USB导入”需求冲突', answer['answer'])
        self.assertTrue(any('冲突' in item for item in answer['missing']))

    def test_actual_control_or_audio_discomfort_is_a_decision_blocker(self):
        for dimension, value in [('controls', '按键不方便'), ('audio_quality', '听不清'), ('operation', '佩戴疼')]:
            state = self.apply('这台设备' + value, category='other_aid', candidate_present=True,
                experiences=[dict(dimension=dimension, value=value, quote=value)])
            answer = s.decision_reply(state, False)
            self.assertIn('优先核实', answer['answer'])
            self.assertTrue(any(value in item for item in answer['missing']))

    def test_material_display_preserves_qualification_when_value_is_shortened(self):
        state = self.apply('这台听书机，卖家说不支持USB导入', category='audio_player', candidate_present=True,
            details=[dict(attribute='导入方式', value='支持USB导入', quote='卖家说不支持USB导入', origin='seller_text')])
        answer = s.decision_reply(state, False)
        self.assertIn('不支持USB导入', answer['answer'])
        self.assertNotIn('写的是“支持USB导入”', answer['answer'])

    def test_audio_operation_and_maintenance_do_not_use_cane_labels(self):
        state = self.apply('这台听书机，卖家说支持USB导入，卖家说可以返厂维修', category='audio_player', candidate_present=True,
            seller_claims=[dict(attribute='operation', value='支持USB导入', quote='卖家说支持USB导入', origin='seller_text'),
                           dict(attribute='maintenance', value='可以返厂维修', quote='卖家说可以返厂维修', origin='seller_text')])
        for answer in [s.decision_reply(state, False), s.render_reply(state, s.choose_next_action(state, 'operation', None), None)]:
            self.assertIn('操作方式', answer['answer'])
            self.assertNotIn('收纳操作', answer['answer'])
            self.assertNotIn('接头维护', answer['answer'])
        self.assertIn('维护与维修', s.decision_reply(state, False)['answer'])

    def test_generic_seller_compatibility_claim_survives_schema_and_provenance(self):
        state = self.apply('这台点显器，卖家说支持手机读屏连接', category='braille_display', candidate_present=True,
            seller_claims=[dict(attribute='compatibility', value='支持手机读屏连接', quote='卖家说支持手机读屏连接', origin='seller_text')])
        answer = s.render_reply(state, s.choose_next_action(state, 'compatibility', None), None)
        self.assertIn('支持手机读屏连接', answer['answer'])
        self.assertIn('卖家', answer['answer'])
        self.assertEqual(answer['evidence'], [])
        with self.assertRaises(ValueError):
            self.apply('卖家没有确认兼容性', category='braille_display', candidate_present=True,
                seller_claims=[dict(attribute='compatibility', value='支持手机读屏连接', quote='卖家说支持手机读屏连接', origin='seller_text')])

    def test_generic_decision_instruction_is_not_saved_as_priority(self):
        for value in ['判断是否适合我', '帮我选', '比较一下']:
            state = self.apply(value, category='audio_player', candidate_present=False,
                needs=[dict(key='priority', value=value, quote=value)])
            self.assertEqual(state['needs'], [])
        state = self.apply('优先USB导入', category='audio_player', candidate_present=False,
            needs=[dict(key='priority', value='USB导入', quote='优先USB导入')])
        self.assertEqual(state['needs'][0]['value'], 'USB导入')

    def test_return_to_cane_uses_its_joint_concern_with_other_category_retained(self):
        state = self.apply('这根是PAS盲杖', category='cane', candidate_present=True,
            identity=dict(model='PAS', quote='这根是PAS', origin='user'))
        state = self.apply('另一件听书机', state, category='audio_player', candidate_present=True,
            object_action='new', object_quote='另一件')
        state = self.apply('回看第一根，接头松动', state, category='cane', object_action='select',
            object_id='A', object_quote='第一根',
            experiences=[dict(dimension='joint_feel', value='接头松动', quote='接头松动')])
        answer = s.decision_reply(state, False)
        self.assertIn('优先核实接头状态', answer['answer'])
        self.assertIn('松动时如何维护或更换', str(answer['next_steps']))
        self.assertNotIn('听书设备', answer['answer'])
        self.assertEqual(len(state['objects']), 2)
        comparison = s.decision_reply(state, True)
        self.assertIn('不同品类', comparison['answer'])
        self.assertIn('听书设备', comparison['answer'])

    def test_first_candidate_image_binding_survives_real_pre_and_post_refresh_order(self):
        old_image = dict(id='p', digest='old')
        state = s.refresh_images(s.empty_shopping(), [old_image])
        patch = s.ShoppingUpdate(category='cane', candidate_present=True,
            identity=dict(model='PAS', origin='image', image_id='p', quote='PAS'))
        state = s.apply_update(state, patch, 1, image_refs=[old_image])
        state = s.refresh_images(state, [old_image])
        self.assertEqual(state['objects'][0]['image_refs'], [old_image])
        new_image = dict(id='p', digest='new')
        state = s.refresh_images(state, [new_image])
        state = s.apply_update(state, s.ShoppingUpdate(category='cane'), 2, image_refs=[new_image])
        state = s.refresh_images(state, [new_image])
        self.assertIsNone(state['objects'][0]['identity'])

    def test_visual_material_as_purchase_purpose_does_not_exit_aid_flow(self):
        for text in ['我想买能读药盒说明的辅具', '想选可以识别衣服颜色的智能眼镜', '想买能读食品包装的助视器']:
            self.assertFalse(s.is_other_visual_request(text), text)
            self.assertTrue(s.is_shopping_turn(text, {'active': True}, scene='aid'), text)
        for text in ['看看杯子是什么颜色', '看看衣服是什么颜色', '不想买智能眼镜了，看看衣服是什么颜色']:
            self.assertTrue(s.is_other_visual_request(text), text)
            self.assertFalse(s.is_shopping_turn(text, {'active': True}, scene='aid'), text)

    def test_transport_question_exits_but_transport_purchase_constraint_stays(self):
        for text in ['这台助视器可以带上飞机吗', '这根盲杖可以带进地铁吗', '我想买的这台助视器可以带上飞机吗']:
            self.assertFalse(s.is_shopping_turn(text, {'active': True}, scene='aid'), text)
        self.assertTrue(s.is_shopping_turn('想买可以带上飞机的听书机', {'active': True}, scene='aid'))

    def test_price_bounds_in_original_material_cannot_be_lost_in_budget_comparison(self):
        for field in ['details', 'seller_claims']:
            for quote in ['卖家说到手总价320元以上', '卖家说到手总价至少320元',
                          '卖家说到手总价超过320元', '卖家说到手总价不低于320元',
                          '卖家说到手总价320元以下', '卖家说到手总价不超过320元']:
                with self.subTest(field=field, quote=quote):
                    # A shortened but literal substring can be extracted from a bound.
                    value = '到手总价320元' if '到手总价320元' in quote else '320元'
                    state = self.apply('这台听书机，预算500元以内，' + quote,
                        category='audio_player', candidate_present=True,
                        needs=[dict(key='budget', value='500元以内', quote='预算500元以内')],
                        **{field: [dict(attribute='total_price', value=value, quote=quote, origin='seller_text')]})
                    answer = s.decision_reply(state, False)
                    self.assertNotIn('在预算以内', answer['answer'])
                    self.assertIn('到手总价', str(answer['missing']))

    def test_bluetooth_statement_survives_separate_unknown_phone_compatibility(self):
        state = self.apply('想买盲文点显器，主要想连接我的手机阅读', category='braille_display', candidate_present=False,
            needs=[dict(key='priority', value='主要想连接我的手机阅读', quote='主要想连接我的手机阅读')])
        text = '这台点显器型号是Braille-Q。卖家说支持蓝牙连接，但没有说支持哪个手机系统和读屏软件。怎么判断是否适合我？'
        state = self.apply(text, state, category='braille_display', candidate_present=True, object_action='new',
            object_id='A', object_quote='这台点显器型号是Braille-Q',
            identity=dict(model='Braille-Q', origin='user', quote='这台点显器型号是Braille-Q'),
            needs=[dict(key='priority', value='怎么判断是否适合我', quote='怎么判断是否适合我')],
            seller_claims=[dict(attribute='connectivity', value='支持蓝牙连接', quote='卖家说支持蓝牙连接', origin='seller_text')])
        answer = s.decision_reply(state, False)
        self.assertIn('支持蓝牙连接', answer['answer'])
        self.assertIn('没有说支持哪个手机系统和读屏软件', answer['answer'])
        self.assertTrue(any('兼容' in item for item in answer['missing']))
        self.assertEqual([n['value'] for n in state['needs'] if n['key'] == 'priority'], ['主要想连接我的手机阅读'])
        self.assertEqual(answer['evidence'], [])
        self.assertEqual([c['attribute'] for c in state['objects'][0]['seller_claims']], ['connectivity'])

    def test_negated_or_conditional_bluetooth_statement_is_still_rejected(self):
        for text in ['卖家没说支持蓝牙连接', '如果卖家说支持蓝牙连接，但没有说支持哪个手机系统和读屏软件',
                     '卖家说支持蓝牙连接，但没有确认支持蓝牙连接']:
            with self.subTest(text=text), self.assertRaises(ValueError):
                self.apply(text, category='braille_display', candidate_present=True,
                    seller_claims=[dict(attribute='connectivity', value='支持蓝牙连接', quote='卖家说支持蓝牙连接', origin='seller_text')])

    def test_upgrade_requirement_is_configuration_not_user_priority(self):
        state = self.apply('我选的是不含朗读版，需要另购升级', category='magnifier', candidate_present=True,
            needs=[dict(key='priority', value='需要另购升级', quote='需要另购升级')],
            details=[dict(attribute='sale_configuration', value='不含朗读版', quote='我选的是不含朗读版', origin='user_text')])
        self.assertFalse(any(n['key'] == 'priority' for n in state['needs']))
        self.assertIn('不含朗读版', s.decision_reply(state, False)['answer'])
        self.assertNotIn('优先考虑', s.decision_reply(state, False)['answer'])

    def test_explicit_upgrade_cost_preference_is_retained(self):
        for text, value in [('我更在意升级费用', '升级费用'), ('我更在意是否需要另购升级', '需要另购升级')]:
            state = self.apply(text, category='magnifier', candidate_present=False,
                needs=[dict(key='priority', value=value, quote=text)])
            self.assertEqual([n['value'] for n in state['needs'] if n['key'] == 'priority'], [value])

    def test_explicit_priority_prefix_does_not_hide_material_support_or_conflict(self):
        state = self.apply('我想了解这种辅助设备，还没有候选', category='other_aid', candidate_present=False)
        state = self.apply('这件设备，卖家说有语音按键提示', state, category='other_aid', candidate_present=True,
            details=[dict(attribute='语音提示', value='有语音按键提示', quote='卖家说有语音按键提示', origin='seller_text')])
        state = self.apply('另一件设备，卖家说没有语音按键提示', state, category='other_aid', candidate_present=True,
            object_action='new', object_quote='另一件',
            details=[dict(attribute='语音提示', value='没有语音按键提示', quote='卖家说没有语音按键提示', origin='seller_text')])
        state = self.apply('比较两件，我更在意语音按键提示', state, category='other_aid', intent='compare',
            needs=[dict(key='priority', value='更在意语音按键提示', quote='我更在意语音按键提示')])
        priority = next(n for n in state['needs'] if n['key'] == 'priority')
        self.assertEqual(priority['value'], '语音按键提示')
        self.assertEqual(priority['quote'], '我更在意语音按键提示')
        answer = s.decision_reply(state, True)
        self.assertIn('第一件的材料涉及你的优先项“语音按键提示”', answer['answer'])
        self.assertIn('第二件所给材料明确写有否定条件，与“语音按键提示”需求冲突', answer['answer'])
        state = self.apply('先不买了', state, category='other_aid', intent='stop')
        self.assertFalse(state['active'])

    def test_priority_prefix_cleanup_preserves_literal_core_and_real_cost_preference(self):
        for value in ['我更在意升级费用', '更在意升级费用', '最看重升级费用', '优先考虑升级费用', '升级费用']:
            state = self.apply(value, category='magnifier', candidate_present=False,
                needs=[dict(key='priority', value=value, quote=value)])
            self.assertEqual(state['needs'][0]['value'], '升级费用')
            self.assertEqual(state['needs'][0]['quote'], value)

    def test_explicit_configuration_requirement_is_not_discarded_as_status(self):
        for text, value in [('我只要已开通朗读的', '已开通'), ('我要不含朗读版', '不含朗读版'),
                            ('我想要已激活的', '已激活'), ('要选未开通的', '未开通'), ('必须已开通', '已开通')]:
            with self.subTest(text=text):
                state = self.apply(text, category='magnifier', candidate_present=False,
                    needs=[dict(key='priority', value=value, quote=text)])
                self.assertEqual([n['value'] for n in state['needs'] if n['key'] == 'priority'], [value])
