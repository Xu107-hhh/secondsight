import unittest
import aid_dispatcher as d
import shopping_service as s

class DispatcherTests(unittest.TestCase):
    def test_visual_request_respects_images_and_remembered_limits(self):
        current = s.empty_shopping()
        proposal = d.VisualGuidance(target='价格', instruction='方便把包装慢慢转一点，让我看看另一面吗？',
                                    action='reposition_camera', image_ids=['photo-1'])
        reply = dict(missing=['价格'])
        self.assertIsNotNone(d.visual_followup(current, reply, proposal, ['photo-1']))
        self.assertIsNone(d.visual_followup(current, reply, proposal, []))
        current['action_constraints'] = [dict(action='reposition_camera')]
        self.assertIsNone(d.visual_followup(current, reply, proposal, ['photo-1']))
        proposal.action = 'provide_text'
        self.assertIsNone(d.visual_followup(current, reply, proposal, ['photo-1']))

    def test_user_is_not_required_to_find_the_information(self):
        proposal=d.VisualGuidance(target='价格',instruction='请把镜头对准商品页面上的价格数字。',action='reposition_camera',image_ids=['p'])
        self.assertIsNone(d.visual_followup(s.empty_shopping(),dict(missing=['价格']),proposal,['p']))

    def test_model_request_never_replaces_answer_or_source(self):
        current = s.apply_update(s.empty_shopping(), s.ShoppingUpdate(category='cane', candidate_present=True),1)
        current.update(dialogue_enabled=True, entry_mode='product')
        update = s.ShoppingUpdate(category='cane',question_attributes=['total_price'],visual_guidance=dict(
            target='价格', instruction='方便把包装稍微转一点，让我看另一面吗？', action='reposition_camera',image_ids=['p']))
        base=dict(answer='价格还不能确认。',missing=['到手总价'],next_steps=[],evidence=[])
        current, reply=s.guide_reply(current,base,update,'多少钱',fields=['total_price'],image_ids=['p'])
        self.assertTrue(reply['answer'].startswith('价格还不能确认。'))
        self.assertEqual(reply['next_steps'],[update.visual_guidance.instruction])
        self.assertEqual(reply['evidence'],[])
        self.assertIsNone(current['dialogue_pending'])

    def test_needs_switch_keeps_old_product_but_clears_viewing_route(self):
        current=s.apply_update(s.empty_shopping(),s.ShoppingUpdate(candidate_present=True,category='cane'),1)
        current.update(entry_mode='needs')
        plan=d.plan(current,dict(product_guidance=dict(object_id='A',identity=None,fields=['total_price'])),
                    s.ShoppingUpdate(entry_mode='needs'), '先不看商品，理清需求')
        self.assertEqual(plan.route,'needs')
        self.assertFalse(plan.product_followup)
        self.assertEqual(len(current['objects']),1)

class DispatcherIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_same_model_call_drives_visual_followup_and_records_plan(self):
        from task_service import TaskService
        from tests.test_shopping_tasks import Complete, response
        from tests.test_task_service import image
        photo=image()
        complete=Complete(response(dict(candidate_present=True,entry_mode='product',question_attributes=['total_price'],
            visual_guidance=dict(target='价格',instruction='方便把包装慢慢转一点，让我看看另一面吗？',
                                 action='reposition_camera',image_ids=[photo['id']]))))
        result=await TaskService(complete).process_turn(dict(scene='aid',text='这根盲杖多少钱',images=[photo]))
        self.assertEqual(result['meta']['llm_calls'],1)
        self.assertEqual(result['state']['shopping']['dispatch']['route'],'attributes')
        self.assertIn('包装慢慢转一点',result['speech'])
        self.assertEqual(result['evidence'],[])
