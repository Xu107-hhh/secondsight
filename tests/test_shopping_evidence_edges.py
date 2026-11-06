"""Decision regressions: preserve cost, speaker and candidate scope end to end."""
import copy
import unittest
import shopping_service as s
from task_service import TaskService
from tests.test_shopping_tasks import Complete, response


def price(quote='卖家说到手价320元包邮', object_id=None):
    return dict(attribute='total_price',value='到手价320元包邮',quote=quote,origin='seller_text',object_id=object_id)


def initial(two=False):
    state=s.apply_update(s.empty_shopping(),s.ShoppingUpdate(category='cane',candidate_present=True,
        needs=[s.Need(key='budget',value='500元以内',quote='预算500元以内')]),1)
    if two:
        state=s.apply_update(state,s.ShoppingUpdate(category='cane',object_action='new',object_quote='另一根'),2)
    return state


def turn(text, state=None, **patch):
    state=state or initial()
    update=s.ShoppingUpdate(category='cane',**patch)
    update=s.normalize_update(update,text,state)
    s.validate_update(update,text,[],3)
    result=s.apply_update(state,update,3)
    return result,s.decision_reply(result,False)


class EvidenceEdgeTests(unittest.TestCase):
    def test_cross_sentence_cost_conditions_prevent_false_budget_match(self):
        for punctuation in ['；','。']:
            with self.subTest(punctuation=punctuation):
                state,answer=turn('卖家说到手价320元包邮'+punctuation+'但税费另付。怎么选？',seller_claims=[price()])
                self.assertNotIn('预算以内',answer['answer'])
                self.assertIn('税费另付',answer['answer'])
                self.assertTrue(any('到手总价' in x for x in answer['missing']))

    def test_configuration_qualifiers_remain_visible_and_block_budget_match(self):
        for suffix in ['，只有90厘米短款才是这个价格','；只有90厘米短款，130厘米620元']:
            with self.subTest(suffix=suffix):
                _,answer=turn('卖家说到手价320元包邮'+suffix+'。怎么选？',seller_claims=[price()])
                self.assertNotIn('预算以内',answer['answer'])
                self.assertIn('90厘米',answer['answer'])

    def test_single_total_price_still_supports_conditional_decision(self):
        for text in ['卖家说到手价320元包邮。怎么选？','卖家说到手价320元包邮。我的预算500元以内。']:
            with self.subTest(text=text):
                state,answer=turn(text,seller_claims=[price()])
                self.assertIn('预算以内',answer['answer'])
                self.assertNotIn('我的预算',state['objects'][0]['seller_claims'][0]['quote'])

    def test_price_context_does_not_absorb_another_candidates_fee(self):
        state,_=turn('第一根的卖家说到手价320元包邮；第二根的卖家说税费另付。',state=initial(True),seller_claims=[price(object_id='A')])
        claim=state['objects'][0]['seller_claims'][0]
        self.assertNotIn('第二根',claim['quote']);self.assertNotIn('另付',claim['quote'])
        self.assertEqual(s._quoted_total_yuan([claim]),320)

    def test_personal_experience_is_preserved_after_seller_statement(self):
        for own in ['我觉得','我还是觉得']:
            for quote in ['接头很松','但'+own+'接头很松']:
                with self.subTest(own=own,quote=quote):
                    _,answer=turn('卖家说接头不松，但'+own+'接头很松。怎么选？',
                        experiences=[dict(dimension='joint_feel',value='接头很松',quote=quote)])
                    self.assertIn('优先核实',answer['answer'])
                    self.assertIn('接头',str(answer['missing']))

    def test_quoted_seller_first_person_is_not_users_experience(self):
        for text in ['卖家说接头很松。','卖家说：“我觉得接头很松。”']:
            with self.subTest(text=text):
                state,_=turn(text,experiences=[dict(dimension='joint_feel',value='接头很松',quote='接头很松')])
                self.assertEqual(state['objects'][0]['experiences'],[])

    def test_later_seller_statement_does_not_erase_earlier_personal_experience(self):
        _,answer=turn('我觉得接头很松，但卖家说接头不松。',
            experiences=[dict(dimension='joint_feel',value='接头很松',quote='我觉得接头很松')])
        self.assertIn('优先核实',answer['answer'])

    def test_explicit_first_candidate_quote_never_updates_current_second(self):
        for quote in ['第一根的卖家说到手价320元包邮','卖家说到手价320元包邮']:
            for obj in ['A',None]:
                with self.subTest(quote=quote,object_id=obj):
                    state,_=turn('第一根的卖家说到手价320元包邮。',state=initial(True),seller_claims=[price(quote,obj)])
                    self.assertEqual(state['current_object_id'],'B')
                    self.assertEqual(len(state['objects'][0]['seller_claims']),1)
                    self.assertEqual(state['objects'][1]['seller_claims'],[])
                    self.assertIn('第一根',state['objects'][0]['seller_claims'][0]['quote'])

    def test_explicit_candidate_conflict_rejected_without_mutating_state(self):
        state=initial(True);before=copy.deepcopy(state)
        with self.assertRaises(ValueError):
            turn('第一根的卖家说到手价320元包邮。',state=state,seller_claims=[price(object_id='B')])
        self.assertEqual(state,before)

    def test_ambiguous_repeated_short_quote_needs_object_scope(self):
        text='第一根卖家说到手价320元包邮；第二根卖家说到手价320元包邮。'
        with self.assertRaises(ValueError):
            turn(text,state=initial(True),seller_claims=[price()])
        state,_=turn(text,state=initial(True),seller_claims=[price(object_id='B')])
        self.assertEqual(state['objects'][0]['seller_claims'],[])
        self.assertEqual(len(state['objects'][1]['seller_claims']),1)

    def test_product_terms_with_letters_are_not_candidate_references(self):
        for value in ['USB-A 接口', 'USB-B 接口', '维生素A', '维生素 A', '等级A', '等级 A', 'A 级材料', '产品A级材料']:
            for target in [None, 'B']:
                with self.subTest(value=value, target=target):
                    text = '卖家说采用' + value
                    state, _ = turn(text, state=initial(True), seller_claims=[dict(
                        attribute='operation', value=value, quote=text,
                        origin='seller_text', object_id=target)])
                    self.assertEqual(state['objects'][0]['seller_claims'], [])
                    self.assertEqual(state['objects'][1]['seller_claims'][0]['value'], value)

    def test_explicit_letter_candidates_still_route_supplements(self):
        for name in ['商品A', '候选A', 'A款', 'A的卖家']:
            with self.subTest(name=name):
                text = name + ('说到手价320元包邮' if name.endswith('卖家') else '的卖家说到手价320元包邮')
                state, _ = turn(text, state=initial(True), seller_claims=[price()])
                self.assertEqual(len(state['objects'][0]['seller_claims']), 1)
                self.assertEqual(state['objects'][1]['seller_claims'], [])
        with self.assertRaises(ValueError):
            turn('商品A的卖家说到手价320元包邮', state=initial(True), seller_claims=[price(object_id='B')])

    def test_explicit_fee_continuations_block_false_budget_match(self):
        for suffix in ['需要另付80元税费', '运费之外税费另付', '税费需要另付80元',
                       '还需支付80元运费', '需要另付80元税费，我的预算500元以内',
                       '运费需自付', '需要额外支付运费', '运费另计', '配件费另收',
                       '需要支付运费', '需要支付手续费', '需要我支付运费', '服务费额外收取']:
            with self.subTest(suffix=suffix):
                state, answer = turn('卖家说到手价320元包邮。' + suffix + '。怎么选？', seller_claims=[price()])
                self.assertNotIn('预算以内', answer['answer'])
                claim = state['objects'][0]['seller_claims'][0]
                self.assertIn(suffix.split('，')[0], claim['quote'])
                self.assertNotIn('我的预算', claim['quote'])

    def test_fee_continuations_stop_at_other_candidate_or_user_budget(self):
        for suffix in ['商品B需要另付80元税费', '但商品B需要另付80元税费',
                       '我的预算需要控制在500元以内', '但我的预算只有500元',
                       '我觉得税费很贵', '但我愿意另付80元税费']:
            with self.subTest(suffix=suffix):
                text = '商品A的卖家说到手价320元包邮。' + suffix + '。'
                state, _ = turn(text, state=initial(True), seller_claims=[price()])
                claim = state['objects'][0]['seller_claims'][0]
                self.assertEqual(s._quoted_total_yuan([claim]), 320)
                self.assertNotIn(suffix, claim['quote'])

    def test_repeated_seller_and_personal_phrases_preserve_real_experience(self):
        for own in ['我觉得', '我也觉得', '我还是觉得']:
            for text in ['卖家说接头很松，但' + own + '接头很松。', own + '接头很松，但卖家说接头很松。']:
                with self.subTest(text=text):
                    state, answer = turn(text, experiences=[dict(dimension='joint_feel', value='接头很松', quote='接头很松')])
                    self.assertEqual(len(state['objects'][0]['experiences']), 1)
                    self.assertIn('优先核实', answer['answer'])
        for text in ['卖家说接头很松，又说接头很松。', '卖家说：“我觉得接头很松，我还是觉得接头很松。”',
                     '卖家说：“接头很松。接头很松是真的。”', '卖家说：“我用过，接头很松。接头很松是真的。”',
                     '卖家说：‘我觉得接头很松。接头很松是真的。’',
                     '卖家说：“我觉得接头很松。”又说：“我觉得接头很松。”',
                     "卖家说：'我觉得接头很松。接头很松是真的。'"]:
            with self.subTest(text=text):
                state, _ = turn(text, experiences=[dict(dimension='joint_feel', value='接头很松', quote='接头很松')])
                self.assertEqual(state['objects'][0]['experiences'], [])


class EvidenceEdgeTaskTests(unittest.IsolatedAsyncioTestCase):
    async def test_first_candidate_supplement_works_through_task_api(self):
        service=TaskService(Complete(response(dict(candidate_present=True)),response(dict(object_action='new',object_quote='另一根')),
            response(dict(seller_claims=[price(object_id='A')]))))
        a=await service.process_turn(dict(text='想买盲杖'))
        b=await service.process_turn(dict(text='换另一根',state=a['state']))
        try:
            result=await service.process_turn(dict(text='第一根的卖家说到手价320元包邮。',state=b['state']))
        except Exception as error:self.fail(str(error))
        objects=result['state']['shopping']['objects']
        self.assertEqual(len(objects[0]['seller_claims']),1);self.assertEqual(objects[1]['seller_claims'],[])
