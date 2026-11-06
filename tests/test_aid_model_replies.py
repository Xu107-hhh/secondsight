import json
import unittest
from task_service import TaskService, TaskError
from tests.test_shopping_tasks import Complete, response

class AuthoredRepliesTests(unittest.IsolatedAsyncioTestCase):
    async def test_catalogue_contradiction_is_repaired_before_speech(self):
        complete=Complete(response(dict(candidate_present=True,entry_mode='product',question_attribute='foldable',
            identity=dict(model='PAS',origin='user',quote='型号是PAS')),answer='这根PAS不能折叠。'),
            json.dumps(dict(answer='按你提供的PAS型号，厂家资料说明标准手柄款可以折叠，所售版本还需对应确认。'),ensure_ascii=False))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='这根盲杖型号是PAS，能折叠吗？'))
        self.assertNotIn('不能折叠',result['speech'])
        self.assertIn('可以折叠',result['speech'])
        self.assertTrue(result['meta']['reply_repaired'])

    async def test_qualified_catalogue_answer_is_not_forced_into_certainty(self):
        answer='PAS标准手柄款资料支持折叠，但还不能确认你面前这件的具体版本。'
        complete=Complete(response(dict(candidate_present=True,entry_mode='product',question_attribute='foldable',
            identity=dict(model='PAS',origin='user',quote='型号是PAS')),answer=answer))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='这根盲杖型号是PAS，能折叠吗？'))
        self.assertEqual(result['speech'],answer)
        self.assertFalse(result['meta']['reply_repaired'])

    def test_capability_checks_respect_named_candidates_and_quoted_conflicts(self):
        from aid_reply import categorical_errors
        current=dict(current_object_id='B')
        constraints=[dict(object_id='A',model='PAS',field='foldable',status='supported',value=True),
                     dict(object_id='B',model='Other',field='foldable',status='supported',value=False)]
        self.assertEqual(categorical_errors('PAS可以折叠，Other不能折叠。',current,constraints),[])
        self.assertTrue(categorical_errors('PAS不能折叠。',current,constraints))
        self.assertEqual(categorical_errors('卖家说PAS不能折叠，但厂家资料说明PAS可以折叠。',current,constraints),[])
        self.assertEqual(categorical_errors('PAS可以折叠而Other不能折叠。',current,constraints),[])
        self.assertTrue(categorical_errors('A不能折叠，B不能折叠。',current,constraints))
        self.assertEqual(categorical_errors('PAS并不是不能折叠。',current,constraints),[])

    def test_questions_and_user_requirements_are_not_product_claims(self):
        from aid_reply import categorical_errors
        constraints=[dict(object_id='A',model='PAS',field='foldable',status='supported',value=True)]
        current=dict(current_object_id='A')
        self.assertEqual(categorical_errors('你说这根不能折叠，是哪里卡住了？',current,constraints),[])
        self.assertEqual(categorical_errors('这根PAS不能折叠吗？',current,constraints),[])
        constraints[0]['value']=False
        self.assertEqual(categorical_errors('你需要能折叠的款式。',current,constraints),[])

    async def test_catalogue_echo_is_not_stored_as_a_seller_claim(self):
        update=dict(candidate_present=True,entry_mode='product',question_attribute='foldable',object_action='new',
            identity=dict(model='PAS',origin='user',quote='这根盲杖型号是PAS'),seller_claims=[
                dict(attribute='foldable',value='折叠盲杖',quote='PAS标准手柄款为折叠盲杖',origin='seller_text')])
        complete=Complete(response(update,answer='PAS标准手柄款资料说明可以折叠，当前销售版本仍需确认。'))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='这根盲杖型号是PAS，能折叠吗？'))
        self.assertEqual(result['state']['shopping']['objects'][0]['seller_claims'],[])
        self.assertEqual(result['evidence'][0]['source_id'],'aid-ambutech-pas')

    async def test_invented_non_catalogue_seller_quote_still_rejects_update(self):
        complete=Complete(response(dict(candidate_present=True,identity=dict(model='PAS',origin='user',quote='型号是PAS'),
            seller_claims=[dict(attribute='foldable',value='不能折叠',quote='卖家说PAS不能折叠',origin='seller_text')]),answer='目前资料还需核对。'))
        with self.assertRaises(TaskError):
            await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='型号是PAS，看看这根盲杖'))

    async def test_catalogue_quote_does_not_hide_an_invented_record_value(self):
        complete=Complete(response(dict(candidate_present=True,identity=dict(model='PAS',origin='user',quote='型号是PAS'),
            seller_claims=[dict(attribute='foldable',value='不能折叠',quote='PAS标准手柄款为折叠盲杖',origin='seller_text')]),answer='目前资料还需核对。'))
        with self.assertRaises(TaskError):
            await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='型号是PAS，看看这根盲杖'))

    async def test_bare_suggestion_to_read_specifications_is_repaired(self):
        complete=Complete(response(dict(candidate_present=True),answer='如果您关心携带尺寸或重量，建议查看商品详情页的规格表确认。'),
            json.dumps(dict(answer='尺寸和重量还没确认，方便把商品说明发来吗？我来核对标注。',followup_topic='product'),ensure_ascii=False))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='想买这根盲杖，方便带出门吗'))
        self.assertTrue(result['meta']['reply_repaired'])
        self.assertNotIn('建议查看',result['speech'])
        self.assertIn('我来核对',result['speech'])


    async def test_original_prose_reaches_speech_without_template(self):
        answer='先按你每天听书的习惯来选，不必为了新功能换设备。你现在听书最费劲的是哪一步？'
        complete=Complete(response(dict(category='audio_player',entry_mode='needs',candidate_present=False),
            answer=answer,followup_topic='audio_player.controls'))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='想买听书机'))
        self.assertEqual(result['answer'],answer)
        self.assertEqual(result['speech'],answer)
        self.assertEqual(result['meta']['llm_calls'],1)
        self.assertEqual(result['state']['shopping']['dialogue_pending'],'audio_player.controls')
        self.assertEqual(result['state']['shopping']['dialogue_asked'],['audio_player.controls'])
        self.assertEqual(result['state']['history'][-1]['text'],answer)
        self.assertIn('最终answer由你完整生成',complete.messages[0][0]['content'])

    async def test_unsafe_prose_is_repaired_once(self):
        complete=Complete(response(dict(candidate_present=True),answer='保证耐用，放心买。'),
            json.dumps(dict(answer='目前还不能判断耐用性，需要这款的具体资料。'),ensure_ascii=False))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='这根盲杖耐用吗'))
        self.assertTrue(result['meta']['reply_repaired'])
        self.assertEqual(result['meta']['llm_calls'],2)
        self.assertNotIn('保证',result['speech'])

    async def test_failed_repair_does_not_return_template_or_unsafe_answer(self):
        complete=Complete(response(dict(candidate_present=True),answer='保证耐用。'),json.dumps(dict(answer='保证耐用。')))
        with self.assertRaises(TaskError):
            await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='这根盲杖耐用吗'))
        self.assertEqual(len(complete.messages),2)

    async def test_wrong_action_label_cannot_bypass_movement_limit(self):
        complete=Complete(response(dict(candidate_present=True,constraints=[dict(action='reposition_camera',reason='unable',quote='不能移动镜头')]),
            answer='请移动镜头看另一面。'),json.dumps(dict(answer='不用移动镜头，我们可以继续用已有资料核对。'),ensure_ascii=False))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='这根盲杖我不能移动镜头'))
        self.assertEqual(result['meta']['llm_calls'],2)
        self.assertEqual(result['speech'],'不用移动镜头，我们可以继续用已有资料核对。')

    async def test_no_followup_does_not_consume_template_topic(self):
        complete=Complete(response(dict(category='audio_player',candidate_present=False,entry_mode='needs'),answer='好的，先按你已有的听书方式考虑。'))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='想买听书机'))
        self.assertIsNone(result['state']['shopping']['dialogue_pending'])
        self.assertEqual(result['state']['shopping']['dialogue_asked'],[])

    async def test_new_unverified_price_is_rejected(self):
        complete=Complete(response(dict(candidate_present=True,question_attribute='total_price'),answer='这根只要99元。'),
            json.dumps(dict(answer='价格还没有确认，先保留这个缺口。'),ensure_ascii=False))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='这根盲杖多少钱'))
        self.assertNotIn('99',result['speech'])
        self.assertTrue(result['meta']['reply_repaired'])

    async def test_budget_cannot_be_promoted_to_product_price(self):
        complete=Complete(response(dict(candidate_present=True,question_attribute='total_price',needs=[
            dict(key='budget',value='20元以内',quote='预算20元以内')]),answer='这根只要20元。'),
            json.dumps(dict(answer='20元是你的预算，商品价格还没有确认。'),ensure_ascii=False))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='预算20元以内，这根盲杖多少钱'))
        self.assertTrue(result['meta']['reply_repaired'])
        self.assertIn('价格还没有确认',result['answer'])

    async def test_conditional_colour_preference_gets_model_clarification(self):
        answer='这根看起来是红白相间，并非纯红。你介意的是纯红色，还是只要带红色都不考虑？'
        complete=Complete(response(dict(candidate_present=True,question_attribute='color',
            needs=[dict(key='priority',value='不想要红色',quote='我不想要红色')]),
            answer=answer,followup_topic='product'))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='我想买盲杖，我不想要红色，这根适合吗'))
        self.assertEqual(result['answer'],answer)
        self.assertEqual(result['meta']['llm_calls'],1)
        self.assertNotIn('不符合',result['answer'])

    async def test_explicit_rejection_is_not_turned_into_sales_persuasion(self):
        answer='明白，带一点红色也不考虑，我们就按这个条件继续找。'
        complete=Complete(response(dict(candidate_present=True,
            needs=[dict(key='priority',value='任何红色都不要',quote='任何红色都不要')]),answer=answer))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='我要买盲杖，任何红色都不要'))
        self.assertEqual(result['answer'],answer)
        self.assertNotIn('？',result['answer'])

    async def test_missing_optional_topic_does_not_trigger_extra_generation(self):
        complete=Complete(response(dict(category='audio_player',entry_mode='needs',candidate_present=False),
            answer='你通常在家听，还是需要通勤时随身携带？'))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='想买听书机'))
        self.assertEqual(result['meta']['llm_calls'],1)
        self.assertEqual(result['state']['shopping']['dialogue_pending'],'audio_player.context')

    async def test_product_followup_requests_material_not_user_read_parameters(self):
        complete=Complete(response(dict(candidate_present=True,question_attributes=['extended_length','total_price']),
            answer='你可以提供这根盲杖的展开长度和价格吗？',followup_topic='product'),
            json.dumps(dict(answer='价格和长度还没看到，方便把商品说明发来吗？我来找标注。',followup_topic='product'),ensure_ascii=False))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='这根盲杖价格和长度符合要求吗'))
        self.assertTrue(result['meta']['reply_repaired'])
        self.assertIn('商品说明',result['speech'])

    async def test_ordinary_look_does_not_opt_into_shopping_prompt(self):
        complete=Complete(response(None,domain='general',goal='看杯子',answer='杯子在桌上。'))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='look',text='桌上有什么'))
        self.assertEqual(result['answer'],'杯子在桌上。')
        self.assertNotIn('最终answer由你完整生成',complete.messages[0][0]['content'])

    async def test_updated_budget_survives_next_model_authored_turn(self):
        complete=Complete(response(dict(category='audio_player',entry_mode='needs',candidate_present=False,needs=[
            dict(key='budget',value='500元以内',quote='预算500元以内')]),answer='先按预算筛选。'),
            response(dict(category='audio_player',entry_mode='needs',candidate_present=False),answer='好的，继续沿用这个预算。'))
        service=TaskService(complete,model_authored=True)
        first=await service.process_turn(dict(scene='aid',text='我想买听书机，预算500元以内'))
        second=await service.process_turn(dict(scene='aid',text='继续',state=first['state']))
        self.assertEqual(second['state']['shopping']['needs'][0]['value'],'500元以内')
        self.assertIn('500元以内',complete.messages[1][1]['content'][0]['text'])
        self.assertEqual(second['meta']['llm_calls'],1)

    async def test_negative_limit_is_not_mistaken_for_purchase_promise(self):
        answer='现在还不能保证耐用，现有资料不足以判断长期使用表现。'
        complete=Complete(response(dict(candidate_present=True),answer=answer))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='这根盲杖耐用吗'))
        self.assertEqual(result['answer'],answer)
        self.assertEqual(result['meta']['llm_calls'],1)

    async def test_misplaced_optional_topic_is_normalized_without_retry(self):
        complete=Complete(response(dict(category='audio_player',entry_mode='needs',candidate_present=False,
            followup_topic='audio_player.context'),answer='你平时在家听还是在通勤时听？'))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='想买听书机'))
        self.assertEqual(result['meta']['llm_calls'],1)
        self.assertEqual(result['state']['shopping']['dialogue_pending'],'audio_player.context')

    async def test_acknowledging_inability_is_not_a_prohibited_instruction(self):
        answer='现在不方便移动镜头或拿起商品，我们先用文字资料来了解。'
        complete=Complete(response(dict(candidate_present=True,constraints=[dict(action='reposition_camera',reason='unable',quote='不能移动镜头')]),answer=answer))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='想买盲杖，不能移动镜头'))
        self.assertEqual(result['meta']['llm_calls'],1)

    async def test_conditional_rejection_cannot_be_declared_unsuitable_without_clarifying(self):
        complete=Complete(response(dict(candidate_present=True,seller_claims=[dict(attribute='color',value='红白相间',quote='卖家说红白相间',origin='seller_text')]),
            answer='这根有红色，不符合你的要求。看看其他款吧。'),
            json.dumps(dict(answer='卖家描述是红白相间。你介意纯红，还是带红色都不能接受？',followup_topic='product'),ensure_ascii=False))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='想买盲杖，卖家说红白相间，我不想要红色'))
        self.assertIn('不能接受',result['answer'])
        self.assertTrue(result['meta']['reply_repaired'])

    async def test_clarifying_rejection_keeps_product_and_literal_preference(self):
        complete=Complete(response(dict(candidate_present=True,entry_mode='product'),answer='这根先保留在候选里。'),
            response(dict(candidate_present=False,entry_mode='needs',intent='correct',object_action='replace',object_id='A',object_quote='先不看这根',
                needs=[dict(key='priority',value='不想要红色',quote='我一点红色都不要')]),answer='明白，任何红色都不考虑，先继续梳理需求。'))
        service=TaskService(complete,model_authored=True)
        first=await service.process_turn(dict(scene='aid',text='我想买这根盲杖'))
        second=await service.process_turn(dict(scene='aid',text='一点红色都不要，先不看这根，帮我继续理清需求。',state=first['state']))
        self.assertEqual(len(second['state']['shopping']['objects']),1)
        self.assertEqual(second['state']['shopping']['needs'][0]['value'],'一点红色都不要')
        self.assertEqual(second['state']['shopping']['entry_mode'],'needs')

    async def test_colour_rejection_does_not_become_refusal_to_try_product(self):
        complete=Complete(response(dict(candidate_present=True,constraints=[
            dict(action='experience',reason='unwilling',quote='一点红色都不要')]),answer='明白，任何红色都不考虑。'))
        result=await TaskService(complete,model_authored=True).process_turn(dict(scene='aid',text='想买盲杖，一点红色都不要'))
        self.assertEqual(result['state']['shopping']['action_constraints'],[])

    async def test_comparison_keeps_sources_for_both_actual_candidates(self):
        complete=Complete(response(dict(candidate_present=True,entry_mode='product',identity=dict(model='PAS',origin='user',quote='型号是PAS')),answer='这根先保留为候选。'),
            response(dict(candidate_present=True,entry_mode='product',object_action='new',object_quote='另一根',identity=dict(model='PGS',origin='user',quote='型号是PGS')),answer='另一根也已保留。'),
            response(dict(candidate_present=True,entry_mode='product',intent='compare',compare_requested=True),answer='我们可以对照这两根的实际资料。'))
        service=TaskService(complete,model_authored=True)
        state=None
        for text in ['这根盲杖型号是PAS','看看另一根盲杖，型号是PGS','比较前面两根']:
            result=await service.process_turn(dict(scene='aid',text=text,state=state));state=result['state']
        payload=json.loads(complete.messages[-1][1]['content'][0]['text'])
        models={s['model'] for s in payload['sources']}
        self.assertTrue({'PAS','PGS'}<=models)
        self.assertEqual(len(state['shopping']['objects']),2)
