"""Dialogue decisions must use signed shopping evidence and current buyer materials."""
import json
import unittest

from task_service import TaskError, TaskService
from test_shopping_tasks import Complete, response
from test_task_service import image


def product(**changes):
    return response(dict(candidate_present=True, entry_mode='product', **changes))


class DialogueGuidanceTests(unittest.IsolatedAsyncioTestCase):
    async def test_meal_greeting_does_not_depend_on_extraction_or_erase_the_aid(self):
        complete = Complete()
        svc = TaskService(complete)
        known = await svc.process_turn(dict(scene='aid', text='卖家说是 PAS 标准手柄款，能折叠吗？'))
        for question in ('你吃饭了吗？', '您好，您吃过晚饭了吗？', '吃饭了没？'):
            result = await svc.process_turn(dict(scene='aid', state=known['state'], text=question))
            self.assertEqual((result['meta']['llm_calls'], result['state'], result['evidence']), (0, known['state'], []))
            self.assertIn('盲杖', result['speech'])
        frame = await svc.process_turn(dict(scene='aid', state=known['state'], text='你吃饭了吗？', images=[image()]))
        self.assertEqual((frame['meta']['llm_calls'], frame['state']), (0, known['state']))
        self.assertEqual(complete.messages, [])

    async def test_greeting_with_a_product_question_still_answers_the_question(self):
        result = await TaskService(Complete()).process_turn(dict(scene='aid',
            text='你吃饭了吗？先给我推荐几个盲杖牌子。'))
        self.assertIn('Ambutech', result['answer'])

    async def test_social_turns_acknowledge_the_speaker_then_resume_only_when_appropriate(self):
        svc = TaskService(Complete())
        fresh = await svc.process_turn(dict(scene='aid', text='晚上好呀！'))
        self.assertTrue(fresh['speech'].startswith('晚上好'))
        self.assertIn('辅具', fresh['speech'])
        meal = await svc.process_turn(dict(scene='aid', text='你吃饭了吗？', state=fresh['state']))
        self.assertIn('惦记', meal['speech'])
        self.assertNotIn('想挑辅具', meal['speech'])
        self.assertEqual(meal['state'], fresh['state'])
        first = await svc.process_turn(dict(scene='aid', text='我想买一根结实的盲杖。', state=fresh['state']))
        for text, opener in [('你还在吗？','在'), ('谢谢你呀！','不客气'), ('那先这样，谢谢你。','不客气')]:
            result = await svc.process_turn(dict(scene='aid', text=text, state=first['state']))
            self.assertTrue(result['speech'].startswith(opener), result['speech'])
            self.assertEqual((result['state'], result['meta']['llm_calls']), (first['state'], 0))
            if opener == '在':
                self.assertIn('盲杖', result['speech'])
            else:
                self.assertNotRegex(result['speech'], '辅具|盲杖|[？?]')
        mixed = await svc.process_turn(dict(scene='aid', text='谢谢你，再推荐几个盲杖品牌。', state=first['state']))
        self.assertEqual(len(mixed['evidence']), 2)

    async def test_unfamiliar_social_phrasing_can_use_the_same_safe_reply(self):
        svc = TaskService(Complete(json.dumps(dict(input_kind='off_topic', social_act='thanks', answer='未经核实的商品')),
                                   json.dumps(dict(input_kind='off_topic', social_act='任意文本'))))
        thanks = await svc.process_turn(dict(scene='aid', text='这可帮了我大忙。'))
        self.assertEqual((thanks['speech'], thanks['meta']['llm_calls']), ('不客气！', 1))
        other = await svc.process_turn(dict(scene='aid', text='今天午饭做些什么好？', state=thanks['state']))
        self.assertNotIn('任意文本', other['speech'])
        self.assertEqual(other['state'], thanks['state'])

    async def test_user_bag_dimension_is_not_a_cane_spec_and_source_remains_traceable(self):
        cases = Complete(product(question_attribute='extended_length', details=[dict(
            attribute='extended_length', origin='user_text', quote='二十五厘米长的包', value='二十五厘米')]))
        svc = TaskService(cases)
        first = await svc.process_turn(dict(scene='aid', text='卖家说是 PAS 标准手柄款，能折叠吗？'))
        self.assertIn('卖家', first['answer'])
        self.assertEqual(first['evidence'][0]['source_id'], 'aid-ambutech-pas')
        bag = await svc.process_turn(dict(scene='aid', text='那能放进我二十五厘米长的包吗？', state=first['state']))
        self.assertIn('二十五厘米', bag['speech'])
        self.assertIn('收纳长度', bag['speech'])
        self.assertIn('问卖家', bag['speech'])
        self.assertNotIn('展开长度', bag['speech'])
        self.assertEqual(bag['speech'].count('？'), 1)
        obj = bag['state']['shopping']['objects'][0]
        self.assertFalse(any('二十五厘米' in d['value'] for d in obj['details']))
        self.assertTrue(any(n['key']=='bag_length' and n['value']=='二十五厘米' for n in bag['state']['shopping']['needs']))
        cited = await svc.process_turn(dict(scene='aid', text='刚才说它能折叠，依据在哪？', state=bag['state']))
        self.assertEqual(cited['meta']['llm_calls'], 0)
        self.assertEqual(cited['evidence'][0]['source_id'], 'aid-ambutech-pas')
        self.assertEqual(cited['state'], bag['state'])
        for query in ('PGS折叠的依据是什么？', 'PGS 的依据在哪？', '收纳长度的依据在哪？'):
            wrong = await svc.process_turn(dict(scene='aid', text=query, state=bag['state']))
            self.assertEqual(wrong['evidence'], [], query)
        removed = await svc.process_turn(dict(scene='aid', text='刚才的依据在哪？', state=bag['state'], images=[image()]))
        self.assertEqual(removed['evidence'], [])

    async def test_empty_input_fragments_and_screenshot_usage_questions_do_not_need_a_model(self):
        svc = TaskService(Complete())
        first = await svc.process_turn(dict(scene='aid', text='卖家说是 PAS 标准手柄款，能折叠吗？'))
        for words, kind in [('这个这个，那个……','unclear'), ('这个功能怎么用？','help'),
                            ('选辅具这个功能怎么用？','help'), ('我只有卖家发来的截图，没有实物，应该怎么核对？','help')]:
            result = await svc.process_turn(dict(scene='aid', text=words, state=first['state']))
            self.assertEqual(result['state'], first['state'])
            self.assertEqual(result['meta']['llm_calls'], 0)
            self.assertEqual(result['meta']['input_kind'], kind)
            if words == '这个功能怎么用？':
                self.assertIn('还是商品', result['answer'])
        self.assertIn('念', result['answer'])

    async def test_spoken_bag_limit_after_an_online_product_is_not_a_verified_cane_length(self):
        svc = TaskService(Complete(product(question_attribute='extended_length')))
        known = await svc.process_turn(dict(scene='aid', text='我在线上看到 Ambutech PAS 标准手柄款，还没有实物。这款能折叠吗？'))
        fit = await svc.process_turn(dict(scene='aid', text='能放进我这个25厘米的背包吗？', state=known['state']))
        self.assertIn('25厘米', fit['answer'])
        self.assertIn('不能确认', fit['answer'])
        self.assertIn('问卖家', fit['answer'])
        self.assertEqual(fit['state']['selected_source_ids'], ['aid-ambutech-pas'])
        basis = await svc.process_turn(dict(scene='aid', text='刚才的依据呢？', state=fit['state']))
        self.assertEqual(basis['evidence'][0]['source_id'], 'aid-ambutech-pas')

    async def test_catalogue_echo_is_not_a_seller_claim_but_invented_claim_still_fails(self):
        text = '我在线上看到 Ambutech PAS 标准手柄款，还没有实物。想用于通勤，帮我核对一下这款能折叠吗？'
        def extracted(quote):
            return product(question_attribute='foldable', identity=dict(model='Ambutech PAS',
                version='标准手柄款', quote='Ambutech PAS 标准手柄款',origin='user'),
                seller_claims=[dict(attribute='foldable', value=quote, quote=quote, origin='seller_text')],
                details=[dict(attribute='material', value='铝制杖身',quote='厂家标注铝制杖身',origin='seller_text')])
        result = await TaskService(Complete(extracted('PAS标准手柄款为折叠盲杖'))).process_turn(dict(scene='aid', text=text))
        obj = result['state']['shopping']['objects'][0]
        self.assertTrue(obj['seller_material_only'])
        self.assertEqual(obj['identity']['model'], 'Ambutech PAS')
        self.assertEqual((obj['seller_claims'], obj['details']), ([], []))
        self.assertEqual([e['source_id'] for e in result['evidence']], ['aid-ambutech-pas'])
        with self.assertRaises(TaskError):
            await TaskService(Complete(extracted('厂家保证折后只有八厘米'))).process_turn(dict(scene='aid', text=text))

    async def test_known_budget_acknowledged_without_repeating_the_product_or_prices(self):
        cases = Complete(product(identity=dict(origin='user', model='PAS', quote='PAS'), question_attribute='foldable'),
                         product(needs=[dict(key='budget',value='两百元以内',quote='预算两百元以内')]))
        svc = TaskService(cases)
        first = await svc.process_turn(dict(scene='aid', text='PAS盲杖能折叠吗'))
        result = await svc.process_turn(dict(scene='aid', state=first['state'], text='预算两百元以内'))
        self.assertEqual(result['answer'], '那这次就按两百元以内的预算来挑。')
        self.assertEqual(result['meta']['llm_calls'], 0)
        self.assertFalse(result['evidence'])
        self.assertEqual(result['state']['shopping']['objects'][0]['identity']['model'], 'PAS')
        changed = await svc.process_turn(dict(scene='aid', state=result['state'], text='预算改成三百元以内。'))
        self.assertEqual(changed['answer'], '好，预算改成三百元以内，接下来按这个范围挑。')
        self.assertEqual(changed['meta']['llm_calls'], 0)

    async def test_seller_screenshot_guidance_survives_a_followup(self):
        complete = Complete(product(question_attribute='weight'), product(question_attribute='extended_length'))
        svc = TaskService(complete)
        first = await svc.process_turn(dict(scene='aid', text='只有卖家截图，这根盲杖多重？'))
        later = await svc.process_turn(dict(scene='aid', state=first['state'], text='它展开多长？'))
        for result in (first, later):
            self.assertIn('问卖家',result['speech'])
            self.assertNotRegex(result['speech'], r'对准|给我看.*包装|握持|试用实物|给我看.*手柄')

    async def test_unquoted_optional_seller_image_detail_does_not_discard_valid_identity(self):
        update = product(identity=dict(model='PAS', origin='image', image_id='photo-1', quote='PAS'),
                         question_attribute='foldable', details=[dict(attribute='类型', origin='seller_image',
                         image_id='photo-1', value='折叠盲杖', quote='折叠铝制盲杖')])
        result = await TaskService(Complete(update)).process_turn(dict(scene='aid', text='只有卖家截图，这根能折叠吗？',
                                                                      images=[image()]))
        obj = result['state']['shopping']['objects'][0]
        self.assertEqual(obj['identity']['model'], 'PAS')
        self.assertEqual(obj['details'], [])
        self.assertEqual(result['state']['selected_source_ids'], ['aid-ambutech-pas'])

    async def test_help_and_noise_never_publish_unverified_claim_or_update_signed_state(self):
        replies = [product(identity=dict(origin='user',model='PGS',quote='PGS'), question_attribute='foldable')]
        for kind in ('help','unclear','off_topic'):
            replies.append(json.dumps(dict(input_kind=kind,answer='厂家保证适合你，价格99元',evidence=[dict(source_id='invented')])))
        svc = TaskService(Complete(*replies))
        first = await svc.process_turn(dict(scene='aid',text='PGS盲杖能折叠吗'))
        for kind, text in [('help','这里能怎么用？'),('unclear','啊然后那个什么'),('off_topic','中午吃什么？')]:
            result = await svc.process_turn(dict(scene='aid',text=text,state=first['state']))
            self.assertEqual(result['meta']['input_kind'],kind)
            self.assertEqual(result['meta']['llm_calls'],1)
            self.assertEqual(result['state'],first['state'])
            self.assertFalse(result['evidence'])
            self.assertNotIn('99',result['speech'])
        for marker in ({}, {'input_kind':'relevant'}, {'input_kind':'unexpected'}):
            with self.assertRaises(TaskError) as ctx:
                await TaskService(Complete(response(None, **marker))).process_turn(dict(scene='aid',text='无名盲杖能折叠吗？'))
            self.assertEqual(ctx.exception.status_code,502)

    async def test_screenshot_words_are_not_kept_as_spoken_seller_claims(self):
        update = product(identity=dict(model='PAS', origin='image', image_id='photo-1', quote='PAS'),
                         seller_claims=[dict(attribute='material', origin='seller_text',
                         value='铝制', quote='折叠铝制盲杖')],
                         details=[dict(attribute='包装长度', origin='seller_text', value='20厘米', quote='20厘米')])
        result = await TaskService(Complete(update)).process_turn(dict(scene='aid', images=[image()],
            text='我只有卖家发来的截图，手边没有实物，只能问卖家。现在该核对什么？'))
        obj = result['state']['shopping']['objects'][0]
        self.assertEqual(obj['identity']['model'], 'PAS')
        self.assertEqual((obj['seller_claims'], obj['details']), ([], []))
        self.assertNotIn('20厘米', result['answer'])

    async def test_rejected_screenshot_extraction_can_offer_help_but_cannot_answer_a_product_question(self):
        svc = TaskService(Complete('invalid json', 'invalid json'))
        known = await svc.process_turn(dict(scene='aid', text='PAS标准手柄款能折叠吗？'))
        payload = dict(scene='aid', images=[image()], state=known['state'])
        guided = await svc.process_turn(dict(payload, text='我只有一张卖家截图，没有实物，现在该问卖家什么？'))
        self.assertTrue(guided['meta']['screenshot_unverified'])
        self.assertIn('问卖家', guided['answer'])
        self.assertEqual(guided['state'], known['state'])
        self.assertEqual(guided['evidence'], [])
        with self.assertRaises(TaskError):
            await svc.process_turn(dict(payload, text='我只有一张卖家截图，这款到手多少元？'))
