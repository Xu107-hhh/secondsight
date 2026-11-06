import unittest

from task_service import TaskService
from test_shopping_tasks import Complete, response
import shopping_service as shopping


class ProductInferenceTests(unittest.IsolatedAsyncioTestCase):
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
