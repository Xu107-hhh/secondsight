import copy
import importlib.util
import json
import unittest
from pathlib import Path

import shopping_service as shopping

ROOT = Path(__file__).resolve().parents[1]


class ProductEvidenceTests(unittest.TestCase):
    def catalogue(self):
        self.assertTrue(hasattr(shopping, 'load_products'), 'catalogue implementation is missing')
        sources = {s['id']: s for s in json.loads((ROOT / 'data/sources.json').read_text())}
        return shopping.load_products(ROOT / 'data/aid-products.json', sources), sources

    def test_official_model_attributes_are_bound_to_specific_product(self):
        products, sources = self.catalogue()
        identity = dict(model='Ambutech PAS', quote='这根是Ambutech PAS', origin='user', image_id='')
        result = shopping.attribute_result(identity, 'foldable', products, sources)
        self.assertEqual(result['status'], 'supported')
        self.assertTrue(result['value'])
        self.assertEqual(result['product_id'], 'ambutech-pas')
        self.assertTrue(result['evidence'][0]['url'].endswith('/aluminum-mobility-cane'))

    def test_foldability_does_not_prove_telescoping_or_exact_weight(self):
        products, sources = self.catalogue()
        identity = dict(model='PAS', quote='PAS', origin='user', image_id='')
        for field in ('telescopic', 'weight', 'smart_features'):
            result = shopping.attribute_result(identity, field, products, sources)
            self.assertEqual(result['status'], 'unknown', field)

    def test_similarity_and_unknown_model_cannot_bind_catalogue(self):
        products, sources = self.catalogue()
        for model in ('类似PAS', 'Ambutech', 'PGS新版本', '未标型号'):
            self.assertEqual(shopping.attribute_result(
                dict(model=model, origin='user', quote=model), 'foldable', products, sources)['status'], 'unknown')

    def test_replaced_label_image_invalidates_identity(self):
        self.assertTrue(hasattr(shopping, 'refresh_images'))
        state = shopping.empty_shopping()
        state = shopping.apply_update(state, shopping.ShoppingUpdate(identity=shopping.Identity(
            model='PAS', origin='image', quote='PAS', image_id='photo-1')), 1)
        state = shopping.refresh_images(state, [{'id': 'photo-1', 'digest': 'first'}])
        changed = shopping.refresh_images(state, [{'id': 'photo-1', 'digest': 'different'}])
        self.assertIsNone(changed['objects'][0]['identity'])
        self.assertIsNotNone(state['objects'][0]['identity'])

    def test_invalid_catalogue_source_does_not_produce_answer(self):
        products, sources = self.catalogue()
        missing = {key: value for key, value in sources.items() if key != 'aid-ambutech-pas'}
        result = shopping.attribute_result(dict(model='PAS', quote='PAS', origin='user'),
                                           'foldable', products, missing)
        self.assertEqual(result['status'], 'unknown')

    def test_explicit_negative_is_distinct_from_unknown(self):
        products, sources = self.catalogue()
        # Synthetic negative evidence: not an assertion about a real PAS product.
        products = copy.deepcopy(products)
        products['ambutech-pas']['attributes']['telescopic'] = dict(
            status='unsupported', value=False, unit='', source_id='synthetic', quote='固定长度，不可伸缩。')
        sources = dict(sources, synthetic=dict(id='synthetic', model='PAS', text='固定长度，不可伸缩。',
            title='Synthetic fixture', url='https://example.org/fixture', location='fixture', verified_on='2026-11-05'))
        result = shopping.attribute_result(dict(model='PAS', quote='PAS', origin='user'),
                                           'telescopic', products, sources)
        self.assertEqual(result['status'], 'unsupported')
        self.assertFalse(result['value'])

    def test_observation_invalidates_independently_of_identity(self):
        for identity in (None,dict(model='PAS',quote='PAS',origin='user')):
            state=shopping.empty_shopping()
            state=shopping.apply_update(state,shopping.ShoppingUpdate(observations=[shopping.Observation(
                attribute='color',value='红色',image_id='photo-1')]),1)
            state['objects'][0]['identity']=identity
            state=shopping.refresh_images(state,[{'id':'photo-1','digest':'red'}])
            changed=shopping.refresh_images(state,[{'id':'photo-1','digest':'blue'}])
            self.assertEqual(changed['objects'][0]['observations'],[])
            deleted=shopping.refresh_images(state,[])
            self.assertEqual(deleted['objects'][0]['observations'],[])
