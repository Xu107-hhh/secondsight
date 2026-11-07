import unittest

import shopping_service as shopping


class PlainAdviceTests(unittest.TestCase):
    def test_platform_names_and_sensory_trial_questions_are_not_model_identifiers(self):
        for platform in ('安卓', 'Android', 'iOS', 'VoiceOver'):
            question = f'我带{platform}去试盲文点显器，怎么当场确认翻页后摸到的是新消息？'
            self.assertEqual(shopping.consultation_category(question, {}), 'braille_display', question)
        self.assertEqual(shopping.consultation_category(
            '我在店里试听书机，重开之后要听到什么才说明它记住刚才的位置？', {}), 'audio_player')
        for text in ('这款点显器型号是 Android-X2，怎么试兼容性？',
                     '我用安卓，想知道 BP-40 点显器是否支持我的手机。'):
            self.assertIsNone(shopping.consultation_category(text, {}), text)

    def test_trial_instructions_are_not_claims_about_a_particular_device(self):
        for text in ('卖家说这台听书机可以不看屏幕自己换一本书，能确认吗？',
                     '这款语音秤标注能去皮，它报的就是净重吗？'):
            self.assertIsNone(shopping.consultation_category(text, {}))
        self.assertIsNone(shopping.direct_consultation('我没问怎么换书，我想问怎么换章。', 'audio_player'))
    def test_single_stated_need_receives_an_action_without_a_followup(self):
        for text, category, expected in [
            ('我想买一根结实的盲杖。', 'cane', '接头'),
            ('我想买一根导盲杖，要结实一点儿的。', 'cane', '接头'),
            ('我想挑个盲杖，平时能放进背包里。', 'cane', '收纳长度'),
            ('我想选个电子助视器，在家看纸质书。', 'magnifier', '纸书'),
            ('我想选个有实体按键的听书机。', 'audio_player', '摸'),
            ('我既要用盲杖探路，也要用它撑住身体。', 'cane', '承重'),
            ('想看药盒上的小字，选什么辅具？', 'other_aid', '小字'),
        ]:
            with self.subTest(text=text):
                self.assertEqual(shopping.consultation_category(text, {}), category)
                update, answer = shopping.direct_consultation(text, category)
                self.assertIn(expected, answer)
                self.assertNotIn('？', answer)
                self.assertFalse(update.candidate_present)
                self.assertTrue(update.needs)
                if '探路' in text:
                    self.assertIn('探路', update.needs[0].value)
                    self.assertIn('撑住身体', update.needs[0].value)
                for need in update.needs:
                    self.assertIn(need.value, need.quote)
                    self.assertIn(need.quote, text)
                shopping.validate_update(update, text, [], 1)

    def test_bag_size_followup_records_measurement_as_a_user_need(self):
        for text in ('我的背包内长二十五厘米。', '包里只能放下二十五厘米长的东西。'):
            current = dict(active=True, category='cane')
            self.assertEqual(shopping.consultation_category(text, current), 'cane')
            update, answer = shopping.direct_consultation(text, 'cane')
            self.assertEqual([(n.key, n.value) for n in update.needs], [('bag_length', '二十五厘米')])
            self.assertIn('二十五厘米', answer)
            self.assertIn('杖尖', answer)

    def test_nontrivial_personal_purpose_is_eligible_for_short_model(self):
        for category, text in [
            ('audio_player', '我想选个听书机，希望不用看屏幕就能换章节。'),
            ('audio_player', '我需要听书机，每次坐长途车都想继续上回听到的位置。'),
            ('cane', '我刚才没说清，其实我更看重好收起来。'),
            ('cane', '我想选一根可以伸缩的盲杖。'),
        ]:
            self.assertEqual(shopping.consultation_category(text, dict(active=True, category=category)), category, text)

    def test_mixed_corrected_or_negative_preferences_are_not_silently_trimmed(self):
        for text in ('我想买根结实的盲杖，还要轻一些。', '我想买盲杖，预算两百元，希望结实。',
                     '刚说错了，现在不要结实，能放包就行。', '我需要盲杖探路，不用它撑住身体。',
                     '我希望盲杖结实、单手折叠方便。'):
            self.assertIsNone(shopping.direct_consultation(text, 'cane'), text)

    def test_candidate_material_real_world_facts_and_ambiguous_starts_use_existing_flow(self):
        for text in ('我想买助视器，卖家说这款支持朗读。', '这件盲杖撑得住我吗？',
                     '我的盲杖到底多重？', '我想买根盲杖，晨光三号耐用吗？',
                     '我想买个X-45助视器，在家读报。', '我看中一根盲杖，价格多少？',
                     '一百元能买到这根吗？', '能带盲杖上飞机吗？', '想买听书机',
                     '读一下药盒上的剂量', '这个要求是能伸缩，看看我这根符合吗？',
                     '推荐几个结实的盲杖牌子。', '我需要买盲杖，A和B哪个结实？', '无名盲杖能折叠吗？',
                     '我想买盲杖，耐用的价格最低是多少？', '我想买个盲文点显器，主要读文档。',
                     '我想选智能眼镜，平时找东西。', '我希望买个辅具，方便读清楚收件人。'):
            self.assertIsNone(shopping.consultation_category(text, dict(active=True, category='cane')), text)

    def test_paper_reading_and_listening_are_one_personal_task(self):
        text = '我一直想挑个助视器。这阵子在家看纸质书看累了想听它读。'
        update = shopping.reading_goal_update(text, {})
        self.assertEqual(update.needs[0].value, '在家看纸质书看累了想听它读')

    def test_medication_label_goal_is_shopping_only_when_asking_for_an_aid(self):
        self.assertFalse(shopping.is_other_visual_request('看不清药盒上的小字，选什么辅具？'))
        self.assertTrue(shopping.is_other_visual_request('帮我读药盒上的药名和用量。'))
