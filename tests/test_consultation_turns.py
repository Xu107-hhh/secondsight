import json
import unittest
from unittest.mock import AsyncMock

from task_service import TaskService, TaskError
from test_task_service import image


class ConsultationTurnTests(unittest.IsolatedAsyncioTestCase):
    async def test_a_matched_trial_uses_observable_content_not_unverified_buttons_or_silence(self):
        for text, topic, expected in (
                ('想当场试盲文点显器翻页后是不是跟着手机走，怎么试？', 'braille_display_sync', '关键词'),
                ('我去试听书机，怎么确认续播的位置？', 'audio_resume', '同一本书')):
            raw = dict(topics=[topic], guidance=dict(quote='怎么', text='没有自动播放就说明不支持这个功能。'))
            result = await TaskService(AsyncMock(return_value=json.dumps(raw))).process_turn(dict(scene='aid', text=text))
            self.assertIn(expected, result['answer'])
            self.assertNotIn('说明不支持', result['answer'])
            self.assertEqual(result['meta']['llm_calls'], 1)

    async def test_supporting_body_weight_never_uses_an_unguarded_trial(self):
        for question in ('我腿没劲，想选根盲杖，能靠着它从椅子上站起来吗？',
                         '我想选一根结实的盲杖，起身时用它借力，怎么选？'):
            svc = TaskService(AsyncMock(return_value=json.dumps(dict(guidance=dict(
                quote='盲杖', text='可直接压着杖站起身来，试试稳不稳。')))))
            result = await svc.process_turn(dict(scene='aid', text=question))
            self.assertIn('额定承重', result['answer'])
            self.assertNotIn('试试稳不稳', result['answer'])
            self.assertEqual(result['meta']['llm_calls'], 0)

    async def test_general_advice_does_not_publish_invented_chinese_prices_or_model_names(self):
        question = '我想选个听书机，希望不用看屏幕就能换章节。'
        for line in ('优先买星光牌，只要两百元，支持离线朗读。',
                     '优先买星光三代，离线读字和语音目录都能用。'):
            svc = TaskService(AsyncMock(return_value=json.dumps(dict(guidance=dict(
                quote='不用看屏幕就能换章节', text=line)), ensure_ascii=False)))
            result = await svc.process_turn(dict(scene='aid', text=question))
            self.assertNotIn('星光', result['answer'])
            self.assertNotIn('离线朗读', result['answer'])
            self.assertEqual(result['evidence'], [])

    async def test_corrected_switch_book_question_keeps_the_original_listening_goal(self):
        svc = TaskService(AsyncMock(return_value=json.dumps(dict(
            topics=['audio_content'], needs=[dict(key='goal', quote='听评书')]))))
        first = await svc.process_turn(dict(scene='aid', text='想选一台听书机，平时用来听评书。'))
        for question in ('刚才我没说准，我没问怎么下载，我想知道能不能不看屏幕自己换一本书。',
                         '怎么试能不能自己切换到另一本书？'):
            result = await svc.process_turn(dict(scene='aid', state=first['state'], text=question))
            self.assertIn('选中', result['speech'])
            self.assertIn('播放', result['speech'])
            self.assertIn('新书的正文', result['speech'])
            self.assertNotRegex(result['speech'], '新书名或|书名就|下载|换章')
            self.assertEqual(result['state']['shopping']['needs'], first['state']['shopping']['needs'])
            self.assertFalse(result['state']['shopping']['objects'])

    async def test_tare_can_be_checked_by_independently_weighing_the_same_item(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('no model needed for this trial')))
        for text in ('我去试会说话的厨房秤，想自己确认它念的是食材净重，不把碗也算进去。店里能怎么试一遍？',
                     '语音秤的去皮怎么测试？'):
            result = await svc.process_turn(dict(scene='aid', text=text))
            answer = result['speech']
            for term in ('直接称', '空碗', '报零', '同一', '两次'):
                self.assertIn(term, answer)
            self.assertLess(answer.index('直接称'), answer.index('空碗'))
            self.assertNotIn('静默', answer)
            self.assertFalse(result['evidence'] or result['state']['shopping']['objects'])

    async def test_optional_memory_conflict_does_not_replace_an_answer(self):
        replies = [
            dict(guidance=dict(quote='评书', text='可以从平时听的评书开始选。'),
                 needs=[dict(key='goal', quote='听评书')]),
            dict(guidance=dict(quote='自己换一本书', text='能否自己换书要看目录能否报书名，以及是否能选中另一部并播放。'),
                 needs=[dict(key='goal', quote='自己换一本书')])]
        svc = TaskService(AsyncMock(side_effect=[json.dumps(d) for d in replies]))
        first = await svc.process_turn(dict(scene='aid', text='想选一台听书机，平时用来听评书。'))
        new = await svc.process_turn(dict(scene='aid', state=first['state'],
            text='刚才我没说准，我没问怎么下载，我想知道能不能不看屏幕自己换一本书。'))
        self.assertIn('另一部并播放', new['answer'])
        self.assertIsNone(new['state']['shopping']['pending_question_key'])
        self.assertIn('听评书', [need['value'] for need in new['state']['shopping']['needs']])

    async def test_independent_selection_is_retained_without_an_unfounded_health_claim(self):
        q = '我想看调料标签，看久又累，先考虑放大镜还是读字器？'
        svc = TaskService(AsyncMock(return_value=json.dumps(dict(guidance=dict(
            quote='看久又累', text='能听字更符合你想少盯着标签的需求，可以先试读字器。这样可以消除视疲劳。')))))
        result = await svc.process_turn(dict(scene='aid', text=q))
        self.assertIn('先试读字器', result['answer'])
        self.assertNotIn('消除视疲劳', result['answer'])

    async def test_general_accessibility_choice_for_uncatalogued_aid(self):
        q = '夜里要自己知道几点，又不想吵醒家人，报时表和触摸表先试哪一种？'
        reply = '先试能摸读时间的表，夜里可以安静地查时间。'
        svc = TaskService(AsyncMock(return_value=json.dumps(dict(guidance=dict(quote='不想吵醒家人', text=reply)))))
        result = await svc.process_turn(dict(scene='aid', text=q))
        self.assertEqual(result['answer'], reply)
        self.assertFalse(result['state']['shopping']['objects'] or result['evidence'])

    async def test_simple_requests_lead_with_a_selection_direction(self):
        for question, direction in [
            ('我想买一根结实的盲杖。', '直杖'),
            ('我想挑个盲杖，平时能放进背包里。', '折叠'),
            ('我想选个有实体按键的听书机。', '书名'),
        ]:
            with self.subTest(question=question):
                result = await TaskService(AsyncMock()).process_turn(dict(scene='aid', text=question))
                self.assertIn(direction, result['speech'].split('。')[0])
                self.assertEqual(result['meta']['llm_calls'], 0)

    async def test_open_question_can_be_answered_outside_the_menu(self):
        question = '我想选个听书机，怕充电线插反，挑哪种充电口更方便？'
        for quote, line, good in [
            ('怕充电线插反', '优先看可正反插的充电口，例如 USB-C。', True),
            ('不属于本轮的条件', '优先看可正反插的充电口。', False),
            ('怕充电线插反', '选 X99，保证防水，售价199元。', False),
        ]:
            with self.subTest(line=line, quote=quote):
                data = dict(guidance=dict(quote=quote, text=line), topics=[], needs=[])
                svc = TaskService(AsyncMock(return_value=json.dumps(data)))
                r = await svc.process_turn(dict(scene='aid', text=question))
                self.assertEqual(line in r['answer'], good)
                self.assertNotIn('日常要用的材料', r['answer'])
                self.assertEqual((r['evidence'], r['state']['shopping']['objects'], r['meta']['llm_calls']), ([], [], 1))

    async def test_try_followup_uses_context_and_answers_the_test(self):
        svc = TaskService(AsyncMock(return_value=json.dumps(dict(guidance=dict(
            quote='在店里怎么试', text='摸着目录键找一本指定的书，听是否报出书名，再按确认键播放。')))))
        first = await svc.process_turn(dict(scene='aid', text='我想选个有实体按键的听书机。'))
        second = await svc.process_turn(dict(scene='aid', text='那我在店里怎么试？', state=first['state']))
        self.assertIn('目录键', second['answer'])
        self.assertEqual(second['state']['shopping']['needs'], first['state']['shopping']['needs'])

    async def test_explicit_trial_question_can_interrupt_needs_interview(self):
        from test_generic_shopping_tasks import extracted
        svc = TaskService(AsyncMock(side_effect=[
            extracted('audio_player', entry_mode='needs', candidate_present=False),
            json.dumps(dict(guidance=dict(quote='怎么当场试',
                text='先播到一章中间，记住一句话，关机再开，听它能否从那句话附近继续播放。')))]))
        first = await svc.process_turn(dict(scene='aid', text='我想买听书机。'))
        self.assertTrue(first['state']['shopping']['dialogue_pending'])
        follow = await svc.process_turn(dict(scene='aid', state=first['state'], text='我想知道续播怎么当场试？'))
        self.assertIn('一章中间', follow['answer'])
        self.assertIsNone(follow['state']['shopping']['dialogue_pending'])

    async def test_short_why_question_keeps_the_subject_of_the_previous_answer(self):
        svc = TaskService(AsyncMock(side_effect=[
            json.dumps(dict(guidance=dict(quote='插反', text='找可正反插的 USB-C 接口。'))),
            json.dumps(dict(guidance=dict(quote='为什么', text='因为插头翻面也能插进同一种接口。')))]))
        first = await svc.process_turn(dict(scene='aid', text='我想挑个听书机，怕插反充电线，选哪种接口方便？'))
        follow = await svc.process_turn(dict(scene='aid', state=first['state'], text='那是为什么呀？'))
        self.assertIn('翻面', follow['answer'])
        self.assertIn('USB-C', str(svc.complete.await_args.args))

    async def test_preferences_get_an_action_and_followups_keep_the_condition(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('unneeded model call')))
        first = await svc.process_turn(dict(scene='aid', text='我想买一根结实的盲杖。'))
        self.assertIn('接头', first['answer'])
        self.assertNotIn('你更在意', first['answer'])
        self.assertEqual((first['state']['shopping']['objects'], first['meta']['llm_calls']), ([], 0))
        self.assertIsNone(first['state']['shopping']['dialogue_pending'])
        brands = await svc.process_turn(dict(scene='aid', text='我说的是，推荐几个不同的盲杖牌子。', state=first['state']))
        self.assertEqual(len(brands['evidence']), 2)
        self.assertIn('耐用', brands['speech'])
        self.assertEqual(brands['state']['shopping']['needs'], first['state']['shopping']['needs'])

    async def test_semantic_turn_has_a_small_contract_and_never_publishes_model_claims(self):
        complete = AsyncMock(return_value=json.dumps(dict(topics=['audio_controls'], needs=[
            dict(key='priority', quote='不用看屏幕就能换章节'), dict(key='budget', quote='三千元')],
            answer='任何机器都防水，3000元就能买到。'), ensure_ascii=False))
        svc = TaskService(complete)
        result = await svc.process_turn(dict(scene='aid', text='我想选个听书机，希望不用看屏幕就能换章节。'))
        prompt = str(complete.await_args.args[0])
        self.assertNotIn('shopping_update', prompt)
        self.assertNotIn('未经核实', result['answer'])
        self.assertNotRegex(result['speech'], '3000|三千|防水|书从哪里')
        self.assertRegex(result['speech'], '键|找书|章节')
        self.assertEqual([n['value'] for n in result['state']['shopping']['needs']], ['不用看屏幕就能换章节'])
        self.assertEqual(result['meta']['llm_calls'], 1)

    async def test_supplier_errors_are_not_replaced_by_apparent_advice(self):
        svc = TaskService(AsyncMock(side_effect=TaskError(429, 'upstream rate limit')))
        with self.assertRaises(TaskError) as caught:
            await svc.process_turn(dict(scene='aid', text='我想选个听书机，希望不用看屏幕就能换章节。'))
        self.assertEqual(caught.exception.status_code, 429)

    async def test_spoken_reference_uses_the_published_order_without_selecting_a_product(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('already listed')))
        listed = await svc.process_turn(dict(scene='aid', text='推荐几个盲杖牌子。'))
        second = await svc.process_turn(dict(scene='aid', state=listed['state'], text='刚才第二个叫什么名字？'))
        self.assertEqual([ref['provider'] for ref in second['evidence']], ['Svarovsky'])
        self.assertNotIn('Ambutech', second['answer'])
        self.assertIn('Or F5 A', second['answer'])
        self.assertEqual(second['state']['shopping']['objects'], [])

    async def test_unfamiliar_request_then_rephrased_task_share_the_small_contract(self):
        svc = TaskService(AsyncMock(side_effect=[
            '{"topics":["cane_pack"],"needs":[{"key":"priority","quote":"嫌占地方"}]}',
            '{"topics":["brand_options"]}']))
        first = await svc.process_turn(dict(scene='aid', text='我正在挑导盲杖，出门老嫌占地方，有什么挑选建议？'))
        self.assertIn('收纳', first['answer'])
        listing = await svc.process_turn(dict(scene='aid', state=first['state'], text='先听几个厂家的名字吧。'))
        self.assertEqual([ref['provider'] for ref in listing['evidence']], ['Ambutech', 'Svarovsky'])
        self.assertEqual(listing['meta']['llm_calls'], 1)

    async def test_asking_for_new_model_after_removing_photo(self):
        svc = TaskService(AsyncMock(side_effect=AssertionError('no details for the new item')),
                          read_aid_labels=AsyncMock(return_value='型号是 Snow 12。'))
        read = await svc.process_turn(dict(scene='aid', text='请读一下图上的型号。', images=[image()]))
        new = await svc.process_turn(dict(scene='aid', state=read['state'], text='我把图撤了。现在手上换了一台，看得出它的型号吗？'))
        self.assertIn('型号', new['answer'])
        self.assertRegex(new['answer'], '无法确认|不能确认|还不能确认')
        self.assertNotIn('Snow', new['speech'])
        self.assertEqual(new['evidence'], [])
        self.assertNotIn('aid_image_read', new['state'])
