"""Shopping guidance regressions with fixed extraction fixtures, never cloud calls."""
import re
import unittest
from unittest.mock import patch

import shopping_service as shopping
from task_service import TaskService
from tests.test_shopping_tasks import Complete, response


SCREENSHOT_TEXT = (
    '我需要一个盲杖，因为我个子比较高，我需要伸缩高度完全展开能在1米以上的盲杖。'
    '你认为这个符合我的要求吗？'
)
LENGTH_GOAL = '伸缩高度完全展开能在1米以上'


def screenshot_patch(**changes):
    value = dict(candidate_present=True, needs=[
        dict(key='goal', value=LENGTH_GOAL, quote='我需要' + LENGTH_GOAL + '的盲杖')])
    value.update(changes)
    return value


class ShoppingIntentGuidanceTests(unittest.TestCase):
    def test_high_stature_does_not_mean_comparing_even_if_model_says_compare(self):
        for intent in ('consult', 'compare'):
            with self.subTest(intent=intent):
                update = shopping.normalize_update(
                    shopping.ShoppingUpdate(category='cane', **screenshot_patch(intent=intent)),
                    SCREENSHOT_TEXT, shopping.empty_shopping())
                self.assertNotEqual(update.intent, 'compare')
                self.assertFalse(update.compare_requested)
                self.assertEqual(update.needs[0].value, LENGTH_GOAL)

    def test_screenshot_recovers_telescoping_and_extended_length(self):
        update = shopping.normalize_update(
            shopping.ShoppingUpdate(category='cane', **screenshot_patch()),
            SCREENSHOT_TEXT, shopping.empty_shopping())
        fields = set(update.question_attributes)
        if update.question_attribute:
            fields.add(update.question_attribute)
        self.assertTrue({'telescopic', 'extended_length'} <= fields, fields)

    def test_explicit_comparisons_and_degree_adverbs_are_distinct(self):
        cases = [
            ('比较两根', 'consult', True),
            ('先根据现有信息比较', 'consult', True),
            ('比较重量', 'compare', True),
            ('比较长度', 'compare', True),
            ('我个子比较高', 'compare', False),
            ('这根比较轻', 'compare', False),
            ('这根比较长', 'compare', False),
        ]
        for text, model_intent, expected in cases:
            with self.subTest(text=text):
                update = shopping.normalize_update(
                    shopping.ShoppingUpdate(category='cane', intent=model_intent),
                    text, shopping.empty_shopping())
                self.assertEqual(update.compare_requested, expected)
                self.assertEqual(update.intent == 'compare', expected)

    def test_negated_feature_preference_does_not_become_a_question(self):
        update = shopping.normalize_update(shopping.ShoppingUpdate(category='cane'),
            '我不在意伸缩，只想要结实的盲杖，这根是PAS', shopping.empty_shopping())
        self.assertNotIn('telescopic', update.question_attributes)

    def test_pointed_candidate_is_not_lost_when_extractor_says_none(self):
        update = shopping.normalize_update(shopping.ShoppingUpdate(category='cane',
            **screenshot_patch(candidate_present=False)), SCREENSHOT_TEXT, shopping.empty_shopping())
        self.assertTrue(update.candidate_present)

    def test_pointing_to_a_requirement_is_not_pointing_to_a_product(self):
        for text in ['这个要求是能伸缩，还没看具体商品', '这个预算是500元，还没有看具体商品']:
            update = shopping.normalize_update(shopping.ShoppingUpdate(category='cane',
                candidate_present=False), text, shopping.empty_shopping())
            self.assertFalse(update.candidate_present, text)


class ShoppingAnswerGuidanceTests(unittest.IsolatedAsyncioTestCase):
    async def test_attribute_guidance_uses_relevant_needs_across_categories(self):
        cases = [
            ('audio_player', '听书机', 'battery_life', '续航至少八小时'),
            ('braille_display', '点显器', 'compatibility', '兼容安卓手机'),
            ('magnifier', '助视器', 'screen_size', '屏幕至少十英寸'),
            ('wearable', '智能眼镜', 'total_price', '预算两千以内'),
        ]
        for category, name, field, goal in cases:
            with self.subTest(category=category):
                complete = Complete(response(dict(category=category, candidate_present=True,
                    intent='attribute', question_attribute=field, needs=[
                        dict(key='goal', value=goal, quote=goal),
                        dict(key='priority', value='操作方便', quote='操作方便')])) )
                result = await TaskService(complete).process_turn(dict(
                    text=f'想买{name}，我要求{goal}，也希望操作方便。这款符合要求吗？',
                    scene='aid', shopping_entry='product'))
                self.assertIn(goal, result['answer'])
                self.assertNotIn('你希望“操作方便”', result['answer'])

    async def test_length_requirement_takes_precedence_over_height_background(self):
        update = screenshot_patch()
        update['needs'].append(dict(key='priority', value='个子比较高', quote='我个子比较高'))
        result = await TaskService(Complete(response(update))).process_turn(
            dict(text=SCREENSHOT_TEXT, scene='aid', shopping_entry='product'))
        for key in ('answer', 'speech'):
            self.assertIn(LENGTH_GOAL, result[key])
            self.assertNotIn('你希望“个子比较高”', result[key])

    async def test_old_telescopic_denial_does_not_hijack_color_question(self):
        complete = Complete(response(screenshot_patch()), response(dict(
            seller_claims=[dict(attribute='telescopic', value='不能伸缩',
                quote='卖家说不能伸缩', origin='seller_text')], question_attribute='telescopic')),
            response(dict(intent='attribute', question_attribute='color')))
        service = TaskService(complete)
        first = await service.process_turn(dict(text=SCREENSHOT_TEXT))
        second = await service.process_turn(dict(state=first['state'], text='卖家说不能伸缩'))
        result = await service.process_turn(dict(state=second['state'], text='这根是什么颜色？'))
        self.assertNotIn('不符合你希望能伸缩', result['answer'])
        self.assertNotIn('接着看另一款', result['answer'])

    async def test_seller_sentence_period_does_not_include_following_fit_question(self):
        text = '卖家说这根不能伸缩，完全展开120厘米。这符合我的要求吗？'
        update = shopping.ShoppingUpdate(category='cane', candidate_present=True, seller_claims=[
            dict(attribute='extended_length', value='完全展开120厘米',
                 quote='卖家说这根不能伸缩，完全展开120厘米。', origin='seller_text')])
        update = shopping.normalize_update(update, text, shopping.empty_shopping())
        shopping.validate_update(update, text, [], 1)
        self.assertEqual(update.seller_claims[0].value, '完全展开120厘米')

    async def test_unknown_length_reply_is_brief_complete_and_spoken(self):
        result = await TaskService(Complete(response(screenshot_patch()))).process_turn(
            dict(scene='aid', text=SCREENSHOT_TEXT))
        self.assertLessEqual(len(result['speech']), 170)
        self.assertIn('1米', result['speech'])
        self.assertIn('伸缩', result['speech'])
        self.assertIn('展开', result['speech'])
        self.assertRegex(result['speech'], r'不能确认|还不确定')
        self.assertIn('？', result['speech'])
        self.assertEqual(result['speech'], result['answer'])

    async def test_chinese_budget_and_height_are_checked_before_durability(self):
        text = '我需要买一根盲杖，然后预算在二十块钱以内。要求高度在一米以上，结实耐用，这个符合我的要求。'
        result = await TaskService(Complete(response(dict(candidate_present=True, needs=[
            dict(key='budget', value='二十块钱以内', quote='预算在二十块钱以内'),
            dict(key='goal', value='要求高度在一米以上', quote='要求高度在一米以上'),
            dict(key='priority', value='结实耐用', quote='结实耐用')])))).process_turn(dict(scene='aid',text=text))
        self.assertEqual(shopping._budget_yuan('二十块钱以内'), 20)
        self.assertIn('二十块钱以内', result['answer'])
        self.assertNotIn('手柄', result['answer'])
        self.assertNotIn('找到手总价', result['answer'])
        self.assertNotIn('要求高度', result['answer'])
        self.assertRegex(result['answer'], r'包装|价签|商品说明')
        self.assertIn('到手总价', result['answer'])
        self.assertIn('展开长度', result['answer'])
        self.assertNotIn('预算上限尚不明确', result['answer'])
        self.assertNotIn('接头松动，还是', result['answer'])
        self.assertLessEqual(len(result['speech']), 160)

    def test_chinese_budget_only_accepts_explicit_upper_limit(self):
        for value, expected in [('一百五十元以内',150), ('两千元封顶',2000),
                                ('预算在二十块钱以内',20), ('二十到三十元',None),
                                ('大约二十元',None), ('二三十元以内',None), ('一百多元以内',None)]:
            self.assertEqual(shopping._budget_yuan(value),expected,value)

    async def test_negative_telescoping_preference_is_not_reversed(self):
        for goal in ['不要伸缩', '不用伸缩', '不需要伸缩', '伸缩不是必须']:
            complete = Complete(response(dict(candidate_present=True, needs=[dict(key='goal', value=goal, quote=goal)],
                seller_claims=[dict(attribute='telescopic', value='不能伸缩', quote='卖家说不能伸缩', origin='seller_text')],
                question_attribute='telescopic')))
            result = await TaskService(complete).process_turn(dict(text='想买盲杖，' + goal + '，卖家说不能伸缩'))
            self.assertNotIn('不符合你希望能伸缩', result['answer'], goal)
    async def test_explicit_no_candidate_does_not_repeat_candidate_question(self):
        complete = Complete(response(dict(candidate_present=False, needs=[
            dict(key='goal', value='听书', quote='想买听书机')])),
            response(dict(candidate_present=False, needs=[
                dict(key='usage', value='在家听书', quote='在家听书')], category='audio_player')))
        service = TaskService(complete)
        first = await service.process_turn(dict(text='想买听书机，目前没有候选'))
        second = await service.process_turn(dict(state=first['state'], text='还没有候选，先按在家听书需求帮我想想'))
        self.assertNotIn('已经有一件想了解的商品', second['answer'])
        self.assertNotEqual(first['next_steps'], second['next_steps'])

    async def test_seller_denial_is_used_for_a_conditional_purchase_judgement(self):
        complete = Complete(response(screenshot_patch()), response(dict(seller_claims=[
            dict(attribute='telescopic', value='不能伸缩', quote='卖家说这根不能伸缩', origin='seller_text')],
            question_attribute='telescopic')))
        service = TaskService(complete)
        first = await service.process_turn(dict(text=SCREENSHOT_TEXT))
        second = await service.process_turn(dict(state=first['state'], text='卖家说这根不能伸缩。这符合我的要求吗？'))
        self.assertIn('不符合', second['answer'])
        self.assertIn('卖家', second['answer'])
        self.assertIn('伸缩', second['answer'])
        self.assertRegex(second['answer'], r'其他|另一|继续')
        self.assertEqual(second['evidence'], [])

    def assert_one_followup(self, result):
        # The response itself must guide the next step; a separate list is not enough.
        for key in ('answer', 'speech'):
            self.assertLessEqual(len(re.findall(r'[？?]', result[key])), 1, result[key])
        self.assertLessEqual(len(result['next_steps']), 1, result['next_steps'])

    def assert_spoken_guidance(self, result):
        for key in ('answer', 'speech'):
            self.assertRegex(result[key],
                r'给我看|我帮你|帮你找|我来|提供.{0,20}(?:资料|说明|型号|标签)|'
                r'告诉我|发来|发给|展示|拍.{0,10}(?:标签|包装)|'
                r'(?:问|向|请).{0,6}(?:卖家|商家)|(?:包装|标签).{0,12}镜头',
                '主回答与播报须包含具体的补充方式，不能只留在 next_steps')
        self.assert_one_followup(result)

    def assert_single_call(self, result, complete, expected_total=1):
        self.assertEqual(result['meta']['llm_calls'], 1)
        self.assertEqual(len(complete.messages), expected_total)

    async def test_screenshot_answer_follows_length_need_and_guides_in_main_speech(self):
        complete = Complete(response(screenshot_patch(intent='compare')))
        result = await TaskService(complete).process_turn(dict(text=SCREENSHOT_TEXT))
        self.assert_single_call(result, complete)
        self.assertEqual(result['state']['shopping']['needs'][0]['value'], LENGTH_GOAL)
        for key in ('answer', 'speech'):
            self.assertIn('伸缩', result[key])
            self.assertIn('展开', result[key])
            self.assertRegex(result[key], r'1米|一米')
            for irrelevant in ('耐用', '精确重量', '接头维护'):
                self.assertNotIn(irrelevant, result[key])
            self.assertRegex(result[key], r'不能确认|无法确认|尚未|还不能|还没有|待核|不确定')
            self.assertNotRegex(result[key], r'(?:已经确认|确定可以|这根可以|资料说明可以)伸缩')
        self.assertEqual(result['evidence'], [])
        self.assert_spoken_guidance(result)

    async def test_unknown_weight_gets_main_answer_guidance(self):
        complete = Complete(response(dict(candidate_present=True, intent='attribute',
            question_attribute='weight', identity=dict(model='PAS', origin='user', quote='PAS'))))
        result = await TaskService(complete).process_turn(dict(text='想买PAS盲杖，它有多重？'))
        self.assert_single_call(result, complete)
        self.assertIn('重量', result['answer'])
        self.assertRegex(result['answer'], r'不能确认|无法确认|还不能|还没有|待核|不确定')
        self.assert_spoken_guidance(result)

    async def test_unknown_model_guides_user_to_show_information_without_knowing_label(self):
        text = '我想要收纳方便的盲杖，这根是什么型号，我不知道'
        complete = Complete(response(dict(candidate_present=True, needs=[
            dict(key='goal', value='收纳方便', quote='想要收纳方便')])) )
        result = await TaskService(complete).process_turn(dict(text=text))
        self.assert_single_call(result, complete)
        self.assertIn('型号', result['answer'])
        self.assertRegex(result['answer'], r'标签|包装|镜头|说明|资料')
        self.assert_spoken_guidance(result)

    async def test_remembered_camera_and_experience_limits_use_text_or_seller_instead(self):
        complete = Complete(
            response(dict(candidate_present=True, constraints=[
                dict(action='reposition_camera', reason='unable', quote='不能移动镜头'),
                dict(action='experience', reason='unwilling', quote='不愿体验')])),
            response(dict(intent='attribute', question_attribute='weight')))
        service = TaskService(complete)
        first = await service.process_turn(dict(text='想买盲杖，我不能移动镜头，也不愿体验'))
        result = await service.process_turn(dict(state=first['state'], text='这根多重？'))
        self.assert_single_call(result, complete, expected_total=2)
        actions = {item['action'] for item in result['state']['shopping']['action_constraints']}
        self.assertEqual(actions, {'reposition_camera', 'experience'})
        for key in ('answer', 'speech'):
            self.assertRegex(result[key], r'文字|说明|资料|卖家|商家')
            self.assertNotRegex(result[key],
                r'(?:请|可以|试着|先|把).{0,8}(?:移动镜头|对准|拍.{0,5}标签|'
                r'握一下|握持一下|试握|折叠一下|折一下)')
        self.assert_spoken_guidance(result)

    async def test_extended_length_seller_material_is_supported_without_official_claim(self):
        complete = Complete(
            response(dict(candidate_present=True, identity=dict(model='X-17', origin='user', quote='X-17'))),
            response(dict(intent='attribute', question_attribute='extended_length', seller_claims=[
                dict(attribute='extended_length', value='完全展开120厘米',
                     quote='卖家说完全展开120厘米', origin='seller_text')])) )
        service = TaskService(complete)
        first = await service.process_turn(dict(text='想买盲杖，这根型号是X-17'))
        result = await service.process_turn(dict(state=first['state'],
            text='卖家说完全展开120厘米。展开长度符合我1米以上的要求吗？'))
        self.assert_single_call(result, complete, expected_total=2)
        for key in ('answer', 'speech'):
            self.assertIn('卖家', result[key])
            self.assertIn('120厘米', result[key])
            self.assertNotRegex(result[key], r'官方(?:已)?确认|厂家资料确认|已独立核实')
        self.assertEqual(result['evidence'], [])
        claims = result['state']['shopping']['objects'][0]['seller_claims']
        self.assertTrue(any(c['attribute'] == 'extended_length' and c['origin'] == 'seller_text'
                            for c in claims))
        self.assert_one_followup(result)

    async def test_known_folded_length_does_not_supply_unknown_extended_length(self):
        complete = Complete(
            response(dict(candidate_present=True, intent='attribute', question_attribute='folded_length',
                identity=dict(model='PAS', origin='user', quote='PAS'))),
            response(dict(intent='attribute', question_attribute='extended_length')))
        original_attribute_result = shopping.attribute_result

        def catalogue_fixture(identity, field, products, sources, category=None):
            if identity and identity.get('model') == 'PAS' and field == 'folded_length':
                return dict(status='supported', value=30, unit='厘米', product_id='fixture', evidence=[])
            return original_attribute_result(identity, field, products, sources, category=category)

        with patch.object(shopping, 'attribute_result', side_effect=catalogue_fixture):
            service = TaskService(complete)
            first = await service.process_turn(dict(text='想买PAS盲杖，它的收纳长度是多少？'))
            self.assertIn('30厘米', first['answer'])
            result = await service.process_turn(dict(state=first['state'], text='完全展开的长度有1米以上吗？'))
        self.assert_single_call(result, complete, expected_total=2)
        for key in ('answer', 'speech'):
            self.assertIn('展开', result[key])
            self.assertRegex(result[key], r'不能确认|无法确认|还不能|还没有|待核|不确定')
            self.assertNotRegex(result[key], r'展开.{0,8}(?:为|是|达到)30厘米')
        self.assert_spoken_guidance(result)

    async def test_stop_wins_without_extra_question_or_model_call(self):
        complete = Complete(response(dict(candidate_present=True)))
        service = TaskService(complete)
        first = await service.process_turn(dict(text='想买盲杖，这根怎么样'))
        result = await service.process_turn(dict(state=first['state'], text='先不买了'))
        self.assertFalse(result['state']['shopping']['active'])
        self.assertEqual(result['meta']['llm_calls'], 0)
        self.assertEqual(len(complete.messages), 1)
        self.assertEqual(result['next_steps'], [])
        self.assertNotRegex(result['answer'], r'给我看|问卖家|提供|[？?]')

    async def test_correction_wins_over_recommendation_and_asks_once(self):
        complete = Complete(response(dict(candidate_present=True)),
            response(dict(intent='correct', correction_quote='刚才说错了')))
        service = TaskService(complete)
        first = await service.process_turn(dict(text='想买盲杖，这根怎么样'))
        result = await service.process_turn(dict(state=first['state'], text='刚才说错了，给个建议'))
        self.assert_single_call(result, complete, expected_total=2)
        self.assertIn('更正', result['answer'])
        self.assertNotIn('耐用', result['answer'])
        self.assertNotIn('问卖家', result['answer'])
        self.assert_one_followup(result)


class DisplayFollowupTests(unittest.IsolatedAsyncioTestCase):
    async def test_cannot_find_label_keeps_the_original_product_question(self):
        complete = Complete(response(screenshot_patch()), response(dict(intent='feedback')))
        service = TaskService(complete)
        first = await service.process_turn(dict(scene='aid', text=SCREENSHOT_TEXT))
        second = await service.process_turn(dict(scene='aid', state=first['state'], text='我不知道型号，也没找到标签'))
        self.assertIn('伸缩', second['answer'])
        self.assertIn('展开', second['answer'])
        self.assertNotIn('主要用途', second['answer'])
        self.assertRegex(second['answer'], r'包装|说明|资料|卖家')
        self.assertLessEqual(second['answer'].count('？'), 1)
        self.assertEqual(len(complete.messages), 2)


if __name__ == '__main__':
    unittest.main()
