import json
import unittest

from task_service import TaskError, TaskService
from test_shopping_tasks import Complete, response
import shopping_service as shopping


class ProductInferenceTests(unittest.IsolatedAsyncioTestCase):
    async def test_unfamiliar_runtime_comparison_only_needs_two_grounded_spans(self):
        text = '想问助视器续航。宣传材料说“典型值九小时”，我开着增强对比读报，可以拿这个数字估时间吗？'
        complete = Complete(json.dumps(dict(input_kind='runtime_gap', claim='典型值九小时', use='开着增强对比读报')))
        result = await TaskService(complete).process_turn(dict(scene='aid', text=text))
        self.assertIn('开着增强对比读报', result['speech'])
        self.assertIn('实测', result['speech'])
        self.assertEqual(result['meta']['llm_calls'], 1)
        self.assertFalse(result['evidence'] or result['state']['shopping']['objects'][0]['identity'])
        self.assertIn('runtime_gap', complete.messages[0][0]['content'])

    async def test_runtime_gap_cannot_use_an_invented_or_seller_derived_condition(self):
        text = '宣传页标称续航九小时。我全程要开语音提醒，能按九小时估计吗？'
        for use in ('打开飞行模式', '标称续航九小时'):
            complete = Complete(json.dumps(dict(input_kind='runtime_gap', claim='续航九小时', use=use)))
            with self.assertRaises(TaskError) as error:
                await TaskService(complete).process_turn(dict(scene='aid', text=text))
            self.assertEqual(error.exception.status_code, 502)
        for text in ('这台是 Luna 6，广告说能用九小时。高亮够吗？',
                     '卖家说最高亮度下连续实测六小时。够看四小时吗？'):
            self.assertIsNone(shopping.runtime_material(text))

    async def test_page_claim_and_different_operating_mode_are_kept_separate(self):
        text = '宣传页写阅读器最长用八小时，可我得一直开着补光。我能照那八小时来安排吗？'
        result = await TaskService(Complete()).process_turn(dict(scene='aid', text=text))
        self.assertIn('补光', result['answer'])
        self.assertIn('实测', result['answer'])
        obj = result['state']['shopping']['objects'][0]
        self.assertFalse(obj['identity'] or obj['seller_claims'] or result['evidence'])
        self.assertIn('最长用八小时', obj['details'][0]['value'])
        self.assertIn(obj['details'][0]['quote'], text)

    async def test_compare_claim_and_operating_conditions_in_either_order(self):
        claim = '商家说这台电子助视器满电可用一天'
        need = '我得把屏幕调到高亮连读两小时'
        for text in (f'{need}。{claim}。凭这个可以判断吗？',
                     f'{claim}。{need}，单凭这句话够我判断吗？'):
            out = await TaskService(Complete()).process_turn(dict(scene='aid', text=text))
            self.assertIn('两小时', out['answer'])
            self.assertIn('实测', out['answer'])
            self.assertEqual(out['meta']['llm_calls'], 0)
            obj = out['state']['shopping']['objects'][0]
            self.assertIsNone(obj['identity'])
            self.assertEqual(obj['seller_claims'][0]['quote'], claim)

    def test_unused_nullable_model_fields_do_not_require_an_object_or_correction(self):
        fields = dict(category='magnifier', object_action='keep', object_quote=None, correction_quote=None)
        update = shopping.ShoppingUpdate.model_validate(shopping.normalize_extraction(fields, '商家说能用一天'))
        shopping.validate_update(update, '商家说能用一天', [], 1)
        for change in (dict(object_action='replace', object_id='A'), dict(intent='correct', remove_ids=['r1'])):
            with self.assertRaises(ValueError):
                bad = shopping.ShoppingUpdate.model_validate(shopping.normalize_extraction(dict(fields, **change), '不清楚'))
                shopping.validate_update(bad, '不清楚', [], 1)

    async def test_advertised_runtime_does_not_guarantee_continuous_use_at_high_brightness(self):
        for text, duration in [
            ('卖家说这个电子放大镜充一次能用一整天。我需要开高亮连续看四小时，只凭这句话能确定够用吗？', '四小时'),
            ('这款助视器，商家标称“全天续航”。我把屏幕亮度调到最高连续阅读6个小时，能撑这么久吗？', '6个小时'),
            ('客服说这台电子助视器满电续航十小时。开最大亮度一直读书3小时够用吗？', '3小时'),
        ]:
            with self.subTest(text=text):
                out = await TaskService(Complete()).process_turn(dict(scene='aid', text=text))
                self.assertEqual(out['meta']['llm_calls'], 0)
                self.assertRegex(out['answer'].split('。')[0], '不能确定|不能确认')
                self.assertIn(duration, out['answer'])
                self.assertIn('亮度', out['answer'])
                self.assertIn('实测', out['answer'])
                self.assertNotRegex(out['speech'], '给我看|包装正面|拍张照')
                self.assertEqual(out['evidence'], [])
                obj = out['state']['shopping']['objects'][0]
                self.assertIsNone(obj['identity'])
                self.assertEqual(obj['seller_claims'][0]['attribute'], 'battery_life')

    def test_brightness_premise_does_not_swallow_a_model_test_condition_or_second_question(self):
        for text in ('卖家说这台助视器是Luna 6，充一次能用一整天。开高亮连续看四小时够用吗？',
                     '卖家说这台助视器在最高亮度连续阅读实测六小时。开高亮连续看四小时够用吗？',
                     '卖家说助视器充一次能用一整天。开高亮连续看四小时够用吗？另外屏幕多大？',
                     '卖家说这台助视器充一次能用一整天。我不需要高亮连续看四小时，想知道充电时间。',
                     '如果卖家说助视器充一次能用一整天，开高亮连续看四小时够用吗？'):
            self.assertIsNone(shopping.premise_question(text, {}), text)

    def test_existing_same_brightness_record_wins_over_the_generic_advertisement(self):
        text = '卖家说这个电子放大镜充一次能用一整天。我需要开高亮连续看四小时，只凭这句话能确定够用吗？'
        update = shopping.premise_question(text, {})
        state = shopping.apply_update(shopping.empty_shopping(), update, 1)
        quote = '卖家说最高亮度下连续看书实测五小时'
        state['objects'][0]['details'].append(dict(attribute='battery_life', value='最高亮度下连续看书实测五小时',
                                                   quote=quote, origin='seller_text'))
        answer = '按你转述的同亮度实测，卖家称连续看书可用五小时。'
        _, out = shopping.guide_reply(state, dict(answer=answer, missing=[], evidence=[], next_steps=[]),
                                      update, text, fields=['battery_life'])
        self.assertEqual(out['answer'], answer)

    async def test_literal_single_premise_uses_no_model_and_never_identifies_a_model(self):
        for text, expected in [
            ('这台拍照读字机，卖家只写了“支持中文识别”。我能据此确定，断网的时候它也能念出来吗？', '离线'),
            ('卖家说支持中文。没网也能读字吗？', '离线'),
            ('这根探路杖只标了铝合金。我有时得压着杖从椅子上起身，它能当支撑杖用吗？', '承重'),
        ]:
            with self.subTest(text=text):
                out = await TaskService(Complete()).process_turn(dict(scene='aid', text=text))
                self.assertEqual(out['meta']['llm_calls'], 0)
                self.assertIn('不能确认', out['answer'].split('。')[0])
                self.assertIn(expected, ''.join(out['missing']))
                self.assertIsNone(out['state']['shopping']['objects'][0]['identity'])
                self.assertEqual(out['evidence'], [])

    def test_extra_claim_question_or_candidate_does_not_bypass_verification(self):
        for text in ('卖家没说支持中文识别，断网时能读吗？', '卖家说支持中文识别和离线读字。断网能读吗？',
                     '我这台X12卖家说支持中文。断网也能读字吗？', '卖家说支持中文，断网也能读吗？那价格呢？',
                     '卖家只写支持中文，断网能读吗，还能翻译吗？', '假如卖家说是铝合金，能撑着起身吗？'):
            self.assertIsNone(shopping.premise_question(text, shopping.empty_shopping()), text)
        self.assertIsNone(shopping.premise_question('卖家说支持中文。断网能读吗？', dict(objects=[{'id':'A'}])))

    async def test_seller_premise_is_not_evidence_for_the_asked_capability(self):
        for category, field, value, quote, follow, missing in [
            ('cane', 'material', '铝合金', '卖家说这根探路杖是铝合金', '能撑着体重从椅子上起身吗？', '承重'),
            ('audio_player', 'language', '支持中文', '卖家说这台读字机支持中文', '没网的时候也能读吗？', '离线'),
        ]:
            with self.subTest(category=category):
                patch = dict(category=category, candidate_present=True, entry_mode='product', question_attribute=field,
                             seller_claims=[dict(attribute=field, value=value, quote=quote, origin='seller_text')])
                out = await TaskService(Complete(response(patch))).process_turn(dict(scene='aid', text=quote + '，' + follow))
                self.assertIn(missing, out['answer'].split('。')[0])
                self.assertIn('不能确认', out['answer'].split('。')[0])
                self.assertIn(missing, ''.join(out['missing']))
                self.assertEqual(out['state']['shopping']['objects'][0]['seller_claims'][0]['quote'], quote)
                if category == 'cane':
                    self.assertNotRegex(out['speech'], '可以试|试一下|试着|握持一下')
                self.assertEqual(out['evidence'], [])

    async def test_multiple_questions_keep_the_other_answer_and_matching_manual(self):
        patch = dict(category='cane', candidate_present=True, entry_mode='product',
                     identity=dict(origin='user', model='PAS', quote='PAS'), question_attribute='foldable')
        out = await TaskService(Complete(response(patch))).process_turn(dict(scene='aid',
            text='我这根探路杖是PAS，能撑住身体吗？另外，能折叠吗？'))
        self.assertIn('不能确认', out['answer'])
        self.assertIn('厂家资料说明可以折叠', out['answer'])
        self.assertEqual(out['evidence'][0]['source_id'], 'aid-ambutech-pas')

    async def test_explicit_seller_denial_of_offline_is_attributed(self):
        text = '卖家说这款必须联网才能读字。我断网能读吗？'
        patch = dict(category='audio_player', candidate_present=True, entry_mode='product',
            details=[dict(attribute='连接方式', value='必须联网才能读字', quote='卖家说这款必须联网才能读字', origin='seller_text')])
        out = await TaskService(Complete(response(patch))).process_turn(dict(scene='aid', text=text))
        self.assertIn('必须联网才能读字', out['answer'])
        self.assertIn('卖家', out['answer'])
        self.assertNotIn('目前还不能确认', out['answer'])
        self.assertEqual(out['evidence'], [])

    async def test_offline_playback_of_downloads_does_not_prove_offline_reading(self):
        quote = '卖家说支持离线播放下载的音频'
        patch = dict(category='audio_player', candidate_present=True, entry_mode='product',
            details=[dict(attribute='离线读字', value='离线播放下载的音频', quote=quote, origin='seller_text')])
        out = await TaskService(Complete(response(patch))).process_turn(dict(scene='aid',
            text=quote + '。这台读字机没网时也能念纸书吗？'))
        self.assertIn('不能确认', out['answer'].split('。')[0])
        self.assertIn('离线', ''.join(out['missing']))

    async def test_strength_advertising_does_not_establish_load_rating(self):
        quote = '卖家说这根探路杖承重强'
        patch = dict(category='cane', candidate_present=True, entry_mode='product',
            seller_claims=[dict(attribute='load_bearing', value='承重强', quote=quote, origin='seller_text')])
        out = await TaskService(Complete(response(patch))).process_turn(dict(scene='aid', text=quote + '。我能靠它起身吗？'))
        self.assertIn('不能确认', out['answer'].split('。')[0])
        self.assertIn('额定承重', out['answer'])

    def test_verified_target_value_is_not_replaced_by_a_generic_gap(self):
        state = shopping.apply_update(shopping.empty_shopping(),
            shopping.ShoppingUpdate(category='audio_player', candidate_present=True), 1)
        source = dict(source_id='example-manual', quote='仅支持联网朗读')
        attribute = dict(status='unsupported', value=False, evidence=[source])
        out = shopping.render_reply(state, dict(kind='answer', attribute='offline_reading'), attribute)
        self.assertIn('不支持', out['answer'])
        self.assertEqual(out['evidence'], [source])
