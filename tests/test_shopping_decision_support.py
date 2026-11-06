"""Purchase decisions: provenance, changing evidence and user constraints."""
import copy
import json
import unittest
from pathlib import Path

import shopping_service as s
from task_service import TaskService
from tests.test_shopping_tasks import Complete, response


def claim(value, attribute='total_price', **kwargs):
    return dict(attribute=attribute, value=value, quote='卖家说' + value,
                origin='seller_text', **kwargs)


class DecisionSupportTests(unittest.TestCase):
    def apply(self, state=None, text='', images=None, **patch):
        state = state or s.empty_shopping()
        update = s.ShoppingUpdate.model_validate(dict(category='cane', **patch))
        update = s.validate_update(update, text, images or [], 1)
        return s.apply_update(state, update, 1, image_refs=images or [])

    def decision(self, state):
        return s.decision_reply(state, len(state['objects']) > 1)

    def test_current_loose_joint_blocks_light_preference(self):
        state=self.apply(text='更在意轻便，接头很松，感觉轻',
            needs=[dict(key='priority',value='轻便',quote='更在意轻便')],
            experiences=[dict(dimension='joint_feel',value='接头很松',quote='接头很松'),
                         dict(dimension='weight_feel',value='轻',quote='感觉轻')])
        state=self.apply(state,text='另一根重',object_action='new',object_quote='另一根',
            experiences=[dict(dimension='weight_feel',value='重',quote='重')])
        reply=self.decision(state)
        self.assertIn('优先核实',reply['answer'])
        self.assertNotIn('优先继续了解',reply['answer'])
        self.assertIn('接头',reply['next_steps'][0])

    def test_negative_and_resolved_joint_feedback_is_not_warning(self):
        for value in ['接头不松','还不知道松不松','原来松，装好后不松了','旧的接头松，这根不松']:
            state=self.apply(text=value,experiences=[dict(dimension='joint_feel',value=value,quote=value)])
            self.assertNotIn('优先核实',self.decision(state)['answer'],value)

    def test_grip_pain_is_not_removed_by_seller_assurance(self):
        state=self.apply(text='握着手疼，卖家说握柄很舒适',
            experiences=[dict(dimension='grip_comfort',value='手疼',quote='握着手疼')],
            seller_claims=[claim('握柄很舒适','operation')])
        self.assertIn('优先核实',self.decision(state)['answer'])

    def test_seller_total_price_updates_budget_without_becoming_official(self):
        state=self.apply(text='预算500元以内，卖家说人民币到手总价320元包邮',
            needs=[dict(key='budget',value='500元以内',quote='预算500元以内')],
            seller_claims=[claim('人民币到手总价320元包邮')])
        reply=self.decision(state)
        self.assertIn('卖家',reply['answer']); self.assertIn('预算以内',reply['answer'])
        self.assertNotIn('实际到手价未确认',reply['answer'])
        self.assertNotIn('到手总价是多少',str(reply['next_steps']))
        self.assertEqual(reply['evidence'],[])

    def test_non_total_or_uncertain_prices_do_not_pass_budget(self):
        for value in ['320元起','约320元','320元运费另算','到手320美元','到手价320至600元','到手价320元或600元','到手价320元不含税']:
            state=self.apply(text='预算500元以内，卖家说'+value,
                needs=[dict(key='budget',value='500元以内',quote='预算500元以内')],seller_claims=[claim(value)])
            self.assertNotIn('预算以内',self.decision(state)['answer'],value)
            self.assertIn('到手总价',str(self.decision(state)['missing']))

    def test_conflicting_price_blocks_choice_until_explicit_correction(self):
        state=self.apply(text='卖家说到手320元包邮',seller_claims=[claim('到手320元包邮')])
        state=self.apply(state,text='卖家说到手620元包邮',seller_claims=[claim('到手620元包邮')])
        self.assertIn('不一致',self.decision(state)['answer'])
        first=state['objects'][0]['seller_claims'][0]['id']
        state=self.apply(state,text='更正，旧报价作废',intent='correct',remove_ids=[first],correction_quote='更正，旧报价作废')
        self.assertNotIn('不一致',self.decision(state)['answer'])

    def test_claim_text_must_be_actual_seller_statement(self):
        for text in ['到手320元包邮','卖家是否说到手320元包邮？','如果卖家说到手320元包邮','卖家没说到手320元包邮']:
            with self.assertRaises(ValueError,msg=text):
                self.apply(text=text,seller_claims=[claim('到手320元包邮')])

    def test_seller_statement_with_followup_question_is_accepted(self):
        state=self.apply(text='卖家说到手320元包邮，值得买吗？',seller_claims=[claim('到手320元包邮')])
        self.assertIn('320元',self.decision(state)['answer'])

    def test_price_extractor_cannot_drop_cost_conditions(self):
        with self.assertRaises(ValueError):
            self.apply(text='卖家说到手320元包邮，但税费另付',seller_claims=[dict(attribute='total_price',
                value='到手320元包邮',quote='卖家说到手320元包邮，但税费另付',origin='seller_text')])

    def test_claims_isolated_across_candidates_and_identity_changes(self):
        state=self.apply(text='PAS，卖家说到手320元包邮',identity=dict(model='PAS',origin='user',quote='PAS'),seller_claims=[claim('到手320元包邮')])
        old=copy.deepcopy(state)
        state=self.apply(state,text='另一根',object_action='new',object_quote='另一根')
        self.assertEqual(state['objects'][1]['seller_claims'],[])
        state=self.apply(old,text='更正为PGS',intent='correct',identity=dict(model='PGS',origin='user',quote='PGS'))
        self.assertEqual(state['objects'][0]['seller_claims'],[])
        state=self.apply(old,text='Ambutech PAS',identity=dict(model='Ambutech PAS',origin='user',quote='Ambutech PAS'))
        self.assertEqual(len(state['objects'][0]['seller_claims']),1)

    def test_image_claim_invalidated_on_delete_and_same_id_replacement(self):
        images=[dict(id='photo-1',digest='original')]
        state=self.apply(text='卖家回复截图',images=images,seller_claims=[dict(attribute='weight',value='净重300克',quote='净重300克',origin='seller_image',image_id='photo-1')])
        self.assertEqual(len(s.refresh_images(state,images)['objects'][0]['seller_claims']),1)
        for changed in [[],[dict(id='photo-1',digest='replacement')]]:
            self.assertEqual(s.refresh_images(state,changed)['objects'][0]['seller_claims'],[])

    def test_official_joint_structure_does_not_assert_durability(self):
        sources={r['id']:r for r in json.loads(Path('data/sources.json').read_text())}
        products=s.load_products('data/aid-products.json',sources)
        for model in ['PAS','PGS']:
            result=s.attribute_result(dict(model=model),'joint_structure',products,sources)
            self.assertEqual(result['status'],'supported')
            self.assertIn('锥形',result['value'])


class DecisionTaskTests(unittest.IsolatedAsyncioTestCase):
    async def test_ambiguous_correction_cannot_be_overwritten_by_recommendation(self):
        service=TaskService(Complete(response({}),response(dict(intent='correct',correction_quote='刚才说错了'))))
        first=await service.process_turn(dict(text='想买盲杖'))
        result=await service.process_turn(dict(state=first['state'],text='刚才说错了，给个建议'))
        self.assertIn('想更正哪',result['answer'])

    async def test_direct_question_uses_seller_evidence_after_followup(self):
        complete=Complete(response(dict(identity=dict(model='PAS',origin='user',quote='PAS'))),
            response(dict(seller_claims=[claim('净重300克','weight')])),
            response(dict(intent='attribute',question_attribute='weight')))
        service=TaskService(complete)
        a=await service.process_turn(dict(text='想买PAS盲杖'))
        b=await service.process_turn(dict(state=a['state'],text='卖家说净重300克'))
        c=await service.process_turn(dict(state=b['state'],text='这根多重？'))
        self.assertIn('卖家',c['answer']);self.assertIn('300克',c['answer'])
        self.assertNotIn('重量的明确说明',str(c['missing']))
        self.assertEqual(c['evidence'],[])
        self.assertIn('原话',complete.messages[-1][0]['content'])

    async def test_stop_has_priority_over_new_claims(self):
        service=TaskService(Complete(response({}),response(dict(intent='stop',seller_claims=[claim('到手320元包邮')]))))
        first=await service.process_turn(dict(text='想买盲杖'))
        result=await service.process_turn(dict(state=first['state'],text='先不买了，卖家说到手320元包邮'))
        self.assertEqual(result['answer'],'好，这次先不选了。')


class ModelExtractionRegressionTests(unittest.IsolatedAsyncioTestCase):
    async def test_seller_continuation_is_not_personal_feeling(self):
        service=TaskService(Complete(response(dict(experiences=[dict(dimension='grip_comfort',value='磨手',quote='握柄磨手')])),
            response(dict(experiences=[dict(dimension='grip_comfort',value='很舒服',quote='握柄很舒服')],
                seller_claims=[claim('可单手收纳','operation')]))))
        a=await service.process_turn(dict(text='想买盲杖，握柄磨手'))
        b=await service.process_turn(dict(state=a['state'],text='卖家说可单手收纳，握柄很舒服。怎么选？'))
        self.assertIn('优先核实',b['answer'])
        self.assertIn('握持不适',b['answer'])
        self.assertEqual(b['state']['shopping']['objects'][0]['experiences'][0]['value'],'磨手')

    async def test_seller_continuation_and_price_prefix_are_preserved(self):
        service=TaskService(Complete(response(dict(needs=[dict(key='budget',value='500元以内',quote='500元以内')])),
            response(dict(seller_claims=[dict(attribute='total_price',value='320元包邮',quote='卖家说到手总价320元包邮',origin='seller_text'),
                dict(attribute='weight',value='300克',quote='净重300克',origin='seller_text')]))))
        a=await service.process_turn(dict(text='想买盲杖，500元以内'))
        try:
            b=await service.process_turn(dict(state=a['state'],text='这根接头很松，卖家说到手总价320元包邮，净重300克。下一步怎么选？'))
        except Exception as e: self.fail(str(e))
        self.assertIn('预算以内',b['answer']); self.assertIn('300克',b['answer'])

    async def test_unspecified_correction_does_not_guess_deleted_fact(self):
        service=TaskService(Complete(response(dict(experiences=[dict(dimension='grip_comfort',value='磨手',quote='握柄磨手')])),
            response(dict(intent='correct',remove_ids=['experience-A-grip_comfort'],correction_quote='刚才说错了',
                experiences=[dict(dimension='grip_comfort',value='不磨手',quote='不磨手')]))))
        a=await service.process_turn(dict(text='想买盲杖，握柄磨手'))
        try: b=await service.process_turn(dict(state=a['state'],text='刚才说错了，给个建议。'))
        except Exception as e: self.fail(str(e))
        self.assertIn('想更正哪',b['answer'])
        self.assertEqual(b['state']['shopping']['objects'][0]['experiences'][0]['value'],'磨手')

    async def test_dropped_adjacent_price_condition_cannot_pass_budget(self):
        service=TaskService(Complete(response(dict(needs=[dict(key='budget',value='500元以内',quote='500元以内')])),
            response(dict(seller_claims=[claim('到手价320元包邮')]))))
        a=await service.process_turn(dict(text='想买盲杖，500元以内'))
        b=await service.process_turn(dict(state=a['state'],text='卖家说到手价320元包邮，但税费另付。怎么选？'))
        self.assertNotIn('预算以内',b['answer'])
        self.assertIn('税费另付',b['answer'])
