"""Task API integration uses deterministic completion fixtures, never live claims."""
import copy
import json
import unittest

from task_service import TaskService, TaskError


def response(patch=None, **kwargs):
    value = dict(answer='未经核查的自由回答：保证结实，而且可以伸缩。', domain='aid', goal='选购盲杖',
                 facts=[], evidence=[], missing=[], next_steps=[], warnings=[], restrictions=[])
    if patch is not None:
        value['shopping_update'] = {'category': 'cane', **patch}
    value.update(kwargs)
    return json.dumps(value, ensure_ascii=False)


class Complete:
    def __init__(self, *replies):
        self.replies, self.messages = list(replies), []

    async def __call__(self, messages):
        self.messages.append(messages)
        return self.replies.pop(0)


class ShoppingTaskTests(unittest.IsolatedAsyncioTestCase):
    async def test_single_call_consultation_remembers_feedback_and_constraints(self):
        complete = Complete(response(dict(needs=[dict(key='goal', value='结实', quote='想要结实的盲杖')])),
            response(dict(intent='feedback', constraints=[dict(action='hold', reason='unable', quote='不能握持')],
                needs=[dict(key='usage', value='半小时', quote='每天半小时')])) )
        service = TaskService(complete)
        first = await service.process_turn(dict(text='想要结实的盲杖'))
        self.assertIn('接头', first['answer'])
        self.assertNotIn('保证结实', first['speech'])
        second = await service.process_turn(dict(state=first['state'], text='不能握持，每天半小时'))
        self.assertEqual(second['state']['shopping']['needs'][0]['value'], '结实')
        self.assertEqual(second['state']['shopping']['action_constraints'][0]['action'], 'hold')
        self.assertNotIn('握持一下', second['speech'])
        self.assertEqual(len(complete.messages), 2)
        self.assertEqual(second['meta']['llm_calls'], 1)

    async def test_attribute_uses_exact_catalogue_not_free_answer(self):
        service = TaskService(Complete(response(dict(intent='attribute', question_attribute='foldable',
            identity=dict(model='Ambutech PAS', quote='Ambutech PAS', origin='user')))))
        result = await service.process_turn(dict(text='这根盲杖是Ambutech PAS，能折叠吗'))
        self.assertIn('可以折叠', result['answer'])
        self.assertIn('按你提供的型号', result['answer'])
        self.assertNotIn('可以伸缩', result['answer'])
        self.assertEqual(result['evidence'][0]['source_id'], 'aid-ambutech-pas')
        replay = await service.process_turn(dict(state=result['state'], action='evidence'))
        self.assertEqual(replay['evidence'], result['evidence'])

    async def test_missing_extraction_cannot_fall_back_to_unguarded_answer(self):
        with self.assertRaises(TaskError) as error:
            await TaskService(Complete(response())).process_turn(dict(text='想买结实的盲杖'))
        self.assertEqual(error.exception.status_code, 502)

    async def test_unknown_is_not_recast_as_negative(self):
        service = TaskService(Complete(response(dict(intent='attribute', question_attribute='telescopic',
            identity=dict(model='PAS', quote='PAS', origin='user')))))
        result = await service.process_turn(dict(text='PAS盲杖可以伸缩吗'))
        self.assertIn('不能确认', result['answer'])
        self.assertNotIn('不支持伸缩', result['speech'])
        self.assertEqual(result['evidence'], [])

    async def test_legacy_nonshopping_answer_and_prompt_stay_unchanged(self):
        complete = Complete(response(None, answer='这台屏幕为12英寸。', domain='aid', goal='读参数'))
        result = await TaskService(complete).process_turn(dict(text='Snow 12屏幕多大'))
        self.assertEqual(result['answer'], '这台屏幕为12英寸。')
        self.assertNotIn('shopping_update', complete.messages[0][0]['content'])
        self.assertFalse(result['state'].get('shopping', {}).get('active'))

    async def test_switch_does_not_reuse_identity_but_keeps_user_conditions(self):
        complete = Complete(response(dict(needs=[dict(key='goal', value='结实', quote='想买结实的盲杖')],
            constraints=[dict(action='hold', reason='unwilling', quote='不想握持')],
            identity=dict(model='PAS', quote='PAS', origin='user'))),
            response(dict(intent='switch', object_action='new', object_quote='换另一根', question_attribute='telescopic')))
        service = TaskService(complete)
        a = await service.process_turn(dict(text='想买结实的盲杖，PAS，不想握持'))
        b = await service.process_turn(dict(state=a['state'], text='换另一根，可以伸缩吗'))
        self.assertEqual(b['state']['shopping']['current_object_id'], 'B')
        self.assertIsNone(b['state']['shopping']['objects'][1]['identity'])
        self.assertEqual(b['state']['shopping']['action_constraints'][0]['action'], 'hold')
        self.assertNotIn('握持一下', b['speech'])
        self.assertIn('不能确认', b['answer'])

    async def test_old_signed_state_migrates_but_tampering_is_rejected(self):
        service = TaskService(Complete(response(dict())))
        old = service._state(None)
        old.pop('shopping', None)
        old = service._sign(old)
        result = await service.process_turn(dict(state=old, text='想买盲杖'))
        self.assertIn('shopping', result['state'])
        forged = copy.deepcopy(result['state'])
        forged['shopping']['needs'] = []
        forged['shopping']['active'] = False
        with self.assertRaises(TaskError) as error:
            await service.process_turn(dict(state=forged, text='继续'))
        self.assertEqual(error.exception.status_code, 422)

    async def test_first_candidate_does_not_need_a_switch_confirmation(self):
        service = TaskService(Complete(response(dict(object_action='new', object_quote='',
            needs=[dict(key='priority', value='结实', quote='想买结实的盲杖')]))))
        result = await service.process_turn(dict(text='这根怎么样，想买结实的盲杖'))
        self.assertEqual(result['state']['shopping']['current_object_id'], 'A')
        self.assertEqual(len(result['state']['shopping']['objects']), 1)

    async def test_rephrased_optional_goal_does_not_block_a_grounded_attribute(self):
        service=TaskService(Complete(response(dict(intent='attribute',question_attribute='foldable',
            needs=[dict(key='goal',value='确认能否折叠',quote='PAS盲杖可以折叠吗')],
            identity=dict(model='PAS',quote='PAS',origin='user')))))
        result=await service.process_turn(dict(text='PAS盲杖可以折叠吗'))
        self.assertIn('可以折叠',result['answer'])
        self.assertNotIn('确认能否折叠',[n['value'] for n in result['state']['shopping']['needs']])

    async def test_active_shopping_can_return_to_ordinary_visual_task(self):
        complete=Complete(response(dict()),response(dict(category='other'),answer='请添加杯子的照片。',domain='general',goal='看杯子'))
        service=TaskService(complete)
        first=await service.process_turn(dict(text='想买盲杖'))
        second=await service.process_turn(dict(state=first['state'],text='看看杯子是什么颜色'))
        self.assertEqual(second['answer'],'请添加杯子的照片。')
        self.assertEqual(second['state']['domain'],'general')
        self.assertFalse(second['state']['shopping']['active'])

    async def test_grip_failure_is_remembered_across_followups(self):
        complete=Complete(response(dict(needs=[dict(key='pain_point',value='接头松',quote='接头松')])),
            response(dict(constraints=[dict(action='hold',reason='unable',quote='握不住')])),response(dict()))
        service=TaskService(complete)
        state=None
        for text in ['想买盲杖，旧的接头松','我握不住','先用现有资料吧']:
            result=await service.process_turn(dict(state=state,text=text));state=result['state']
        self.assertEqual(state['shopping']['action_constraints'][0]['action'],'hold')
        self.assertNotIn('握持一下',result['answer'])

    async def test_compare_does_not_hide_requested_attribute(self):
        complete=Complete(response(dict(identity=dict(model='PAS',quote='PAS',origin='user'))),
            response(dict(object_action='new',object_quote='另一根',identity=dict(model='PGS',quote='PGS',origin='user'))),
            response(dict(intent='compare',question_attribute='telescopic')))
        service=TaskService(complete)
        a=await service.process_turn(dict(text='想买PAS盲杖'))
        b=await service.process_turn(dict(state=a['state'],text='另一根是PGS'))
        result=await service.process_turn(dict(state=b['state'],text='比较这两根，都能伸缩吗'))
        self.assertIn('伸缩',result['answer'])
        self.assertIn('不能确认',result['answer'])
        self.assertIn('前一根',result['answer'])
        self.assertIn('当前这根',result['answer'])

    async def test_two_attribute_questions_are_both_answered(self):
        complete=Complete(response(dict(intent='attribute',question_attribute='foldable',
            identity=dict(model='PAS',quote='PAS',origin='user'))))
        result=await TaskService(complete).process_turn(dict(text='PAS盲杖能折叠吗，重量是多少'))
        self.assertIn('可以折叠',result['answer'])
        self.assertIn('重量',result['answer'])
        self.assertIn('不能确认',result['answer'])

    async def test_usage_and_explicit_next_step_produce_actionable_decision(self):
        complete=Complete(response(dict(needs=[dict(key='goal',value='结实',quote='结实'),dict(key='pain_point',value='接头松',quote='接头松')],
            experiences=[dict(dimension='weight_feel',value='重',quote='重'),dict(dimension='grip_comfort',value='舒服',quote='舒服')])),
            response(dict(needs=[dict(key='usage',value='半小时',quote='上下班半小时')])),response(dict()))
        service=TaskService(complete);state=None;answers=[]
        for text in ['想买结实的盲杖，原来接头松，这根重但舒服','上下班半小时','下一步怎么选']:
            result=await service.process_turn(dict(state=state,text=text));state=result['state'];answers.append(result['answer'])
        self.assertNotEqual(answers[-1],answers[-2])
        self.assertTrue(result['next_steps'])
        self.assertIn('半小时',result['answer'])

    async def test_unknown_reply_does_not_cycle_previous_invitations(self):
        complete=Complete(response(dict(needs=[dict(key='pain_point',value='接头松',quote='接头松')])),response(dict()),response(dict()))
        service=TaskService(complete);state=None
        for text in ['想买盲杖，接头松','不知道型号','先看已有信息']:
            result=await service.process_turn(dict(state=state,text=text));state=result['state']
        self.assertNotIn('握持一下',result['answer'])
        self.assertNotIn('标签出现在镜头',result['answer'])

    async def test_declining_trial_does_not_end_information_request(self):
        service=TaskService(Complete(response(dict(intent='stop'))))
        result=await service.process_turn(dict(text='想买盲杖，但不试用了，先说说已知情况'))
        self.assertTrue(result['state']['shopping']['active'])
        self.assertNotIn('先不选了',result['answer'])
        self.assertTrue(result['state']['shopping']['action_constraints'])

    async def test_unknown_comparison_still_gives_a_feasible_next_step(self):
        complete=Complete(response(dict()),response(dict(object_action='new',object_quote='另一根')),
            response(dict(intent='compare')))
        service=TaskService(complete)
        a=await service.process_turn(dict(text='想买结实的盲杖'))
        b=await service.process_turn(dict(state=a['state'],text='另一根也不知道型号'))
        result=await service.process_turn(dict(state=b['state'],text='先根据已有信息比较'))
        self.assertTrue(result['next_steps'])
        self.assertIn('不能',result['answer'])

class ShoppingRoundTwoTests(unittest.IsolatedAsyncioTestCase):
    async def test_removed_image_revokes_function_identity_but_retained_image_does_not(self):
        from test_task_service import image
        for retained in ([], [image('other')], [image()]):
            with self.subTest(ids=[i['id'] for i in retained]):
                service = TaskService(Complete(response(dict(question_attribute='foldable',
                    identity=dict(model='PAS', quote='Ambutech PAS', origin='image', image_id='photo-1'))),
                    response(dict(question_attribute='foldable'))))
                first = await service.process_turn(dict(text='这根盲杖能折叠吗', images=[image()]))
                result = await service.process_turn(dict(state=first['state'], text='还能确认折叠吗', images=retained))
                if any(i['id'] == 'photo-1' for i in retained):
                    self.assertIn('可以折叠', result['answer'])
                else:
                    self.assertIsNone(result['state']['shopping']['objects'][0]['identity'])
                    self.assertIn('不能确认', result['answer'])
                    self.assertEqual(result['evidence'], [])

    async def test_removing_images_keeps_explicit_user_model(self):
        from test_task_service import image
        service = TaskService(Complete(response(dict(identity=dict(model='PAS',quote='PAS',origin='user'))),
            response(dict(question_attribute='foldable'))))
        first = await service.process_turn(dict(text='想买PAS盲杖',images=[image()]))
        result = await service.process_turn(dict(state=first['state'],text='能折叠吗',images=[]))
        self.assertIn('按你提供的型号PAS',result['answer'])
        self.assertIn('可以折叠',result['answer'])

    async def test_open_photo_question_enters_only_explicitly_classified_cane(self):
        from test_task_service import image
        complete = Complete(response(dict(category='cane', needs=[dict(key='goal',value='结实',quote='想要结实的')])))
        result = await TaskService(complete).process_turn(dict(text='这个怎么样，想要结实的',images=[image()]))
        self.assertTrue(result['state']['shopping']['active'])
        self.assertIsNone(result['state']['shopping']['objects'][0]['identity'])
        self.assertIn('接头',result['answer'])
        self.assertEqual(result['meta']['llm_calls'],1)
        self.assertIn('shopping_update',complete.messages[0][0]['content'])

    async def test_open_photo_other_or_unknown_keeps_original_response(self):
        from test_task_service import image
        for patch,domain,answer in [(dict(category='other'),'general','这是杯子。'),
                (dict(category='unknown'),'general','当前图片还看不清物品。'),
                (None,'aid','这是助视器，需核对型号。')]:
            service=TaskService(Complete(response(patch,domain=domain,answer=answer)))
            result=await service.process_turn(dict(text='这个怎么样',images=[image()]))
            self.assertFalse(result['state']['shopping']['active'])
            self.assertEqual(result['answer'],answer)

    async def test_open_question_without_image_does_not_invent_candidate(self):
        complete=Complete(response(None,domain='general',answer='可以说说想了解的物品。'))
        result=await TaskService(complete).process_turn(dict(text='这个怎么样'))
        self.assertFalse(result['state']['shopping']['active'])
        self.assertNotIn('shopping_update',complete.messages[0][0]['content'])

    async def test_comparison_recap_uses_both_experiences_budget_and_one_seller_question(self):
        complete=Complete(response(dict(needs=[dict(key='pain_point',value='接头松',quote='接头松'),
            dict(key='budget',value='500元以内',quote='500元以内')],
            identity=dict(model='PAS',quote='PAS',origin='user'),
            experiences=[dict(dimension='weight_feel',value='重',quote='重')])),
            response(dict(object_action='new',object_quote='另一根',identity=dict(model='PGS',quote='PGS',origin='user'),
                experiences=[dict(dimension='grip_comfort',value='握柄不舒服',quote='握柄不舒服')])),
            response(dict(intent='compare')))
        service=TaskService(complete);state=None
        for text in ['想买PAS盲杖，原来接头松，预算500元以内，这根重','另一根是PGS，握柄不舒服','比较两根，下一步怎么选']:
            result=await service.process_turn(dict(state=state,text=text));state=result['state']
        for expected in ['重','握柄不舒服','500元以内','接头松']:
            self.assertIn(expected,result['answer'])
        self.assertEqual(len(result['next_steps']),1)
        self.assertIn('问卖家',result['next_steps'][0])
        self.assertTrue(result['evidence'])
        self.assertNotIn('更耐用',result['answer'])

    async def test_replaced_same_id_can_bind_new_label_without_old_attributes(self):
        from test_task_service import image
        service=TaskService(Complete(response(dict(question_attribute='material',identity=dict(
            model='PAS',quote='PAS',origin='image',image_id='photo-1'))),
            response(dict(question_attribute='material',identity=dict(
            model='PGS',quote='PGS',origin='image',image_id='photo-1')))))
        first=await service.process_turn(dict(text='盲杖什么材质',images=[image()]))
        result=await service.process_turn(dict(state=first['state'],text='再核对材质',images=[image(suffix='AAAA')]))
        self.assertIn('复合结构',result['answer'])
        self.assertNotIn('铝制杖身',result['answer'])
        self.assertEqual(result['state']['shopping']['objects'][0]['identity']['model'],'PGS')

    async def test_open_mixed_photos_without_focus_cannot_activate_shopping(self):
        from test_task_service import image
        complete=Complete(response(dict(category='cane'),domain='general',answer='请说明想了解哪件物品。'))
        result=await TaskService(complete).process_turn(dict(text='这个怎么样',images=[image(),image('other')]))
        self.assertFalse(result['state']['shopping']['active'])

    async def test_open_photo_missing_category_cannot_default_to_cane(self):
        from test_task_service import image
        raw=json.loads(response({},domain='general',answer='还不能确认物品。'))
        raw['shopping_update'].pop('category')
        result=await TaskService(Complete(json.dumps(raw))).process_turn(dict(text='这个怎么样',images=[image()]))
        self.assertFalse(result['state']['shopping']['active'])

    async def test_correction_and_comparison_are_applied_in_one_turn(self):
        service=TaskService(Complete(response(dict(experiences=[dict(dimension='weight_feel',value='重',quote='重')])),
            response(dict(intent='correct',remove_ids=['experience-A-weight_feel'],correction_quote='刚才说错了，其实不重',
                experiences=[dict(dimension='weight_feel',value='不重',quote='不重')]))))
        first=await service.process_turn(dict(text='想买盲杖，这根重'))
        result=await service.process_turn(dict(state=first['state'],text='刚才说错了，其实不重，再比较一下'))
        self.assertEqual(result['state']['shopping']['objects'][0]['experiences'][0]['value'],'不重')
        self.assertIn('不重',result['answer'])

    async def test_negated_comparison_never_overrides_stop(self):
        service=TaskService(Complete(response(dict()),response(dict(intent='stop'))))
        first=await service.process_turn(dict(text='想买盲杖'))
        result=await service.process_turn(dict(state=first['state'],text='不比较了，先不买'))
        self.assertFalse(result['state']['shopping']['active'])
        self.assertEqual(result['next_steps'],[])
        self.assertNotIn('问卖家',result['speech'])

    async def test_denied_model_is_revoked_before_next_function_answer(self):
        service=TaskService(Complete(response(dict(identity=dict(model='PAS',quote='PAS',origin='user'),
            needs=[dict(key='budget',value='500元',quote='500元')])),
            response(dict(intent='correct',correction_quote='刚才说错了，不是PAS，型号不知道')),
            response(dict(question_attribute='foldable'))))
        state=None
        for text in ['想买PAS盲杖，预算500元','刚才说错了，不是PAS，型号不知道','还能确认折叠吗']:
            result=await service.process_turn(dict(state=state,text=text));state=result['state']
        self.assertIsNone(state['shopping']['objects'][0]['identity'])
        self.assertIn('不能确认',result['answer'])
        self.assertEqual(result['evidence'],[])
        self.assertEqual(state['shopping']['needs'][0]['value'],'500元')

    async def test_image_classified_as_aid_obeys_existing_travel_reuse_consent(self):
        from test_task_service import image
        for rename,reuse in [(False,False),(True,False),(True,True)]:
            with self.subTest(rename=rename,reuse=reuse):
                complete=Complete(response(dict(category='cane')),response(None,domain='travel',answer='请核对承运方规定。'))
                service=TaskService(complete)
                first=await service.process_turn(dict(text='这个怎么样，想要结实的',images=[image()]))
                await service.process_turn(dict(state=first['state'],text='乘飞机有哪些规定',images=[image('renamed' if rename else 'photo-1')],reuse_aid=reuse))
                actual=[c for c in complete.messages[-1][1]['content'] if c['type']=='image_url']
                self.assertEqual(len(actual),1 if reuse else 0)

    async def test_explicit_purchase_model_survives_extractor_omission(self):
        result=await TaskService(Complete(response(dict(question_attribute='foldable')))).process_turn(
            dict(text='想买PAS盲杖，它能折起来吗'))
        self.assertIn('可以折叠',result['answer'])
        self.assertIn('按你提供的型号PAS',result['answer'])

    async def test_uncertain_conditional_or_multiple_models_are_not_filled_in(self):
        for text in ['想买盲杖，但不确定是不是PAS','如果想买PAS盲杖，它能折叠吗',
                     '想买PAS或PGS盲杖，能折叠吗','我不想买PAS盲杖，它能折叠吗']:
            with self.subTest(text=text):
                result=await TaskService(Complete(response(dict(question_attribute='foldable')))).process_turn(dict(text=text))
                self.assertFalse(any(obj['identity'] for obj in result['state']['shopping']['objects']))
                self.assertEqual(result['evidence'], [])

    async def test_explicit_priority_refinement_updates_choice_without_correction_ritual(self):
        service=TaskService(Complete(response(dict(needs=[dict(key='priority',value='结实',quote='结实')])),
            response(dict(needs=[dict(key='priority',value='轻便',quote='我更在意轻便')]))))
        first=await service.process_turn(dict(text='想买结实的盲杖'))
        result=await service.process_turn(dict(state=first['state'],text='我更在意轻便'))
        needs={n['key']:n['value'] for n in result['state']['shopping']['needs']}
        self.assertEqual(needs['priority'],'轻便')
        self.assertIsNone(result['state']['shopping']['pending_question_key'])

    async def test_explicit_loose_joint_problem_is_not_asked_again_if_extractor_bundles_it(self):
        service=TaskService(Complete(response(dict(needs=[dict(key='priority',value='结实的，旧的接头容易松',quote='想要结实的，旧的接头容易松')]))))
        result=await service.process_turn(dict(text='这个盲杖怎么样，想要结实的，旧的接头容易松'))
        self.assertNotIn('更在意接头松动，还是',result['answer'])
        self.assertTrue(any(n['key']=='pain_point' for n in result['state']['shopping']['needs']))
