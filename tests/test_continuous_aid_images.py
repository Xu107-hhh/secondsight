"""Camera continuation is distinct from an explicit snapshot/removal."""
import json
import unittest
from task_service import TaskService, TaskError
from test_shopping_tasks import Complete, response
from test_task_service import image


def reply(model=None, image_id=None, **patch):
    update=dict(candidate_present=True,entry_mode='product',question_attribute='foldable',**patch)
    if model:
        update['identity']=dict(model=model,origin='image',image_id=image_id,quote=model)
    return response(update,answer='可以继续按已看到的型号资料核对折叠方式，具体销售版本仍需确认。')


class ContinuousAidImagesTests(unittest.IsolatedAsyncioTestCase):
    async def test_next_frame_preserves_identity_without_storing_image_bytes(self):
        service=TaskService(Complete(reply('PAS','visual-1'),reply()),model_authored=True)
        first=await service.process_turn(dict(scene='aid',text='这根盲杖能折叠吗',images=[image('visual-1')]))
        second=await service.process_turn(dict(scene='aid',image_mode='continuous',text='我转过来了，再看看',
            images=[image('visual-2')],state=first['state']))
        self.assertEqual(second['state']['shopping']['objects'][0]['identity']['model'],'PAS')
        self.assertEqual(second['evidence'][0]['source_id'],'aid-ambutech-pas')
        self.assertNotIn('data:image',json.dumps(second['state']))

    async def test_two_candidates_keep_separate_image_identity(self):
        service=TaskService(Complete(reply('PAS','v1'),reply('PGS','v2',object_action='new',object_quote='另一根'),
            reply(intent='compare',compare_requested=True)),model_authored=True)
        state=None
        for text,picture in [('看看这根盲杖','v1'),('看看另一根盲杖','v2'),('比较这两根','v3')]:
            result=await service.process_turn(dict(scene='aid',image_mode='continuous',text=text,images=[image(picture)],state=state))
            state=result['state']
        self.assertEqual([o['identity']['model'] for o in state['shopping']['objects']],['PAS','PGS'])
        self.assertEqual({e['source_id'] for e in result['evidence']},{'aid-ambutech-pas','aid-ambutech-pgs'})

    async def test_snapshot_removal_still_revokes_continuously_retained_identity(self):
        service=TaskService(Complete(reply('PAS','v1'),reply(),response(dict(candidate_present=True,entry_mode='product'),answer='型号依据已撤回。')),model_authored=True)
        first=await service.process_turn(dict(scene='aid',text='看看盲杖',images=[image('v1')]))
        second=await service.process_turn(dict(scene='aid',image_mode='continuous',text='再看看',images=[image('v2')],state=first['state']))
        third=await service.process_turn(dict(scene='aid',text='我撤掉照片，继续核对',images=[],state=second['state']))
        self.assertIsNone(third['state']['shopping']['objects'][0]['identity'])
        self.assertEqual(third['evidence'],[])

    async def test_replaced_image_id_does_not_keep_old_identity(self):
        service=TaskService(Complete(reply('PAS','v1'),response(dict(candidate_present=True,entry_mode='product'),answer='这次画面还不能确认型号。')),model_authored=True)
        first=await service.process_turn(dict(scene='aid',text='看看盲杖',images=[image('v1')]))
        second=await service.process_turn(dict(scene='aid',image_mode='continuous',text='换个画面',images=[image('v1',suffix='AAAA')],state=first['state']))
        self.assertIsNone(second['state']['shopping']['objects'][0]['identity'])

    async def test_old_image_is_not_available_for_new_visual_claims(self):
        service=TaskService(Complete(reply('PAS','v1'),reply('PGS','v1')),model_authored=True)
        first=await service.process_turn(dict(scene='aid',text='看看盲杖',images=[image('v1')]))
        with self.assertRaises(TaskError):
            await service.process_turn(dict(scene='aid',image_mode='continuous',text='看另一面',images=[image('v2')],state=first['state']))

    async def test_many_frames_keep_evidence_metadata_bounded(self):
        service=TaskService(Complete(reply('PAS','v0'),*[reply() for _ in range(20)]),model_authored=True)
        state=None
        for n in range(21):
            result=await service.process_turn(dict(scene='aid',image_mode='continuous',text='看看这根盲杖',images=[image('v'+str(n))],state=state))
            state=result['state']
        obj=state['shopping']['objects'][0]
        self.assertEqual(obj['identity']['model'],'PAS')
        self.assertLessEqual(len(obj['image_refs']),3)

    async def test_continuous_mode_is_restricted_to_aid_turns(self):
        service=TaskService(Complete(),model_authored=True)
        for payload in [dict(scene='look',text='看看'),dict(scene='travel',text='坐车'),
                        dict(scene='aid',action='evidence'),dict(scene='aid',text='看看',images=[image('v1'),image('v2')])]:
            with self.assertRaises(TaskError) as error:
                await service.process_turn(dict(payload,image_mode='continuous'))
            self.assertEqual(error.exception.status_code,422)

    async def test_magnifier_continuation_keeps_previous_verified_picture_facts(self):
        first_reply=response(dict(category='magnifier',candidate_present=True,entry_mode='product',
            identity=dict(model='Snow 12',origin='image',image_id='v1',quote='Snow 12')),
            answer='型号是Snow 12，所给资料写机身1050克。',facts=[dict(key='weight',value=1050,unit='克',
                origin='image',image_id='v1',quote='机身1050克',subject='Snow 12')])
        second_reply=response(dict(category='magnifier',candidate_present=True,entry_mode='product'),
            answer='可以继续按之前的型号和材料核对，不能据此保证实际携带体验。')
        service=TaskService(Complete(first_reply,second_reply),model_authored=True)
        first=await service.process_turn(dict(scene='aid',text='帮我看看这台助视器重量',images=[image('v1')]))
        second=await service.process_turn(dict(scene='aid',image_mode='continuous',text='翻到另一面了，接着看看',
            images=[image('v2')],state=first['state']))
        obj=second['state']['shopping']['objects'][0]
        self.assertEqual(obj['identity']['model'],'Snow 12')
        self.assertTrue(any(f['key']=='weight' and f['image_id']=='v1' for f in obj['verified_facts']))
