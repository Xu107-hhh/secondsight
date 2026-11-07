"""New-client request boundary, retry identity and final-message ownership."""
import copy
import sys
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient
import server
from task_service import TaskService, TaskError


class DialogueProtocolTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.calls = 0
        owner = self

        class Engine:
            def __init__(self, service):
                self.service = service

            async def turn(self, request, state, started):
                owner.calls += 1
                state.update(revision=state['revision'] + 1, answer='已接到本轮问题。')
                return dict(state=self.service._sign(state), answer=state['answer'], speech=state['answer'])

        self.module = SimpleNamespace(UnifiedDialogue=Engine)
        self.service = TaskService(AsyncMock())

    async def test_retry_reuses_same_response_without_reprocessing_and_is_not_mutable(self):
        payload = dict(dialogue_version=1, scene='aid', turn_id='synthetic-retry', text='我想选辅具')
        with patch.dict(sys.modules, {'dialogue_service': self.module}):
            first = await self.service.process_turn(payload)
            saved = copy.deepcopy(first)
            first['state']['answer'] = '被调用者改写'
            repeated = await self.service.process_turn(payload)
        self.assertEqual(self.calls, 1)
        self.assertEqual(saved, repeated)

    async def test_reusing_turn_id_for_different_text_is_rejected(self):
        payload = dict(dialogue_version=1, scene='aid', turn_id='synthetic-conflict', text='原问题')
        with patch.dict(sys.modules, {'dialogue_service': self.module}):
            await self.service.process_turn(payload)
            with self.assertRaises(TaskError) as error:
                await self.service.process_turn(dict(payload, text='另一问题'))
        self.assertEqual(error.exception.status_code, 409)
        self.assertEqual(self.calls, 1)

    async def test_foreign_instance_signature_and_oversized_context_are_rejected_before_model(self):
        foreign = TaskService(AsyncMock(), signing_key=b'other-isolated-process')
        state = foreign._sign(foreign._state(None))
        for extra in (dict(state=state), dict(conversation_context=[dict(role='assistant', text='x')]*7)):
            with self.assertRaises(TaskError) as error:
                await self.service.process_turn(dict(dialogue_version=1, scene='look', text='继续问', **extra))
            self.assertEqual(error.exception.status_code, 422)
        self.service.complete.assert_not_called()


class DialogueResponseOwnershipTests(unittest.TestCase):
    def test_unified_final_message_is_not_rewritten_by_legacy_web_enrichment(self):
        client = TestClient(server.app)
        result = dict(state={'id':'synthetic'}, answer='这条尚未独立核验。', speech='这条尚未独立核验。',
                      message_id='synthetic-turn', message={'id':'synthetic-turn','text':'这条尚未独立核验。'},
                      meta={'latency_ms':1, 'llm_calls':1})
        server._hits.clear()
        with patch.object(server, 'API_KEY', 'synthetic-test-key'), patch.object(
                server.task_service, 'process_turn', AsyncMock(return_value=result)), patch.object(
                server.shopping_web, 'enhance', AsyncMock(return_value=result)) as enrich:
            response = client.post('/task/turn', json=dict(dialogue_version=1, scene='aid', text='继续核对'))
        self.assertEqual(response.status_code, 200)
        enrich.assert_not_called()
        body = response.json()
        self.assertEqual(body['answer'], body['speech'])
        self.assertEqual(body['answer'], body['message']['text'])
