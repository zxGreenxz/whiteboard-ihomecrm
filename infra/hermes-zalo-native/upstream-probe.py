import asyncio
import importlib.util
import json
import os
from pathlib import Path
import sys
import time
import uuid
from datetime import datetime, timezone

sys.path.insert(0, os.environ['PROBE_UPSTREAM'])
from hermes_cli.plugins import PluginManager, PluginContext, PluginManifest
from gateway.platform_registry import platform_registry
from gateway.config import PlatformConfig
from gateway.platforms.base import BasePlatformAdapter
from gateway.platforms.event import MessageEvent
from gateway.session import SessionSource

plugin_path = Path(os.environ['PROBE_PLUGIN'])
spec = importlib.util.spec_from_file_location('ihome_native_probe', plugin_path / '__init__.py', submodule_search_locations=[str(plugin_path)])
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
manager = PluginManager()
manifest = PluginManifest(name='ihome-zalo-native', kind='platform', source='user', path=str(plugin_path))
module.register(PluginContext(manifest, manager))
entry = platform_registry.get('zalo_personal')
assert entry is not None and entry.check_fn()

async def composition_probe():
    adapter = entry.adapter_factory(PlatformConfig(enabled=True))
    assert isinstance(adapter, BasePlatformAdapter)
    received = asyncio.Event()
    async def handler(event):
        assert isinstance(event, MessageEvent)
        assert event.text == 'personal native fixture'
        assert 'trợ lý cá nhân' in event.channel_prompt and 'room_observe' not in event.channel_prompt and 'crm_read_my_day' not in event.channel_prompt
        assert event.source.profile == 'native-fixture'
        assert event.source.user_id == '200'
        assert event.allow_gateway_control is True
        received.set()
        return None  # No model is configured or called in this probe.
    adapter.set_message_handler(handler)
    assert await adapter.connect()
    try:
        await asyncio.wait_for(received.wait(), 10)
        result = await adapter.send('200', 'Phòng trống – native reply', reply_to='m1')
        assert result.success and result.message_id == '987654'
        duplicate = await adapter.send('200', 'Phòng trống – native reply', reply_to='m1')
        assert duplicate.success and duplicate.message_id == result.message_id
        denied = await adapter.send('300', 'wrong destination')
        assert not denied.success and not denied.retryable
        proactive = await adapter.send('200', 'Fresh proactive reply')
        assert proactive.success
        # Đợt 5: bridge nhận chữ đã bỏ ký hiệu markdown (zalo_text.py nạp được trong plugin thật).
        plain = await adapter.send('200', '**Đã lập** `PC-2612-0101`', reply_to='m2')
        assert plain.success
    finally:
        await adapter.disconnect()
    print(json.dumps({'registration': True, 'upstreamBaseAdmission': True, 'receive': True, 'send': True, 'dedup': True, 'foreignDenied': True}))


async def delivery_probe(mode):
    from gateway import delivery_ledger as ledger
    from gateway.run_startup import GatewayStartupMixin

    adapter = entry.adapter_factory(PlatformConfig(enabled=True))
    adapter.set_owner_profile('native-fixture')
    assert await adapter.connect()
    requests = []
    request = adapter._request

    async def observed_request(route, body):
        if route == '/v1/send':
            requests.append(body)
        result = await request(route, body)
        if route == '/v1/send' and len(requests) == 1:
            if mode == 'cron-http-loss':
                assert result.get('status') == 'sent'
                raise TimeoutError('fixture HTTP response lost after bridge persisted SENT')
            if mode == 'cron-late-ack':
                assert result.get('status') == 'outcome_unknown'

                async def wait_for_late_receipt():
                    # Same-ID status reads have no provider effect. Return the
                    # original failure only once the late ACK has cleared the latch.
                    while (await request(route, body)).get('status') != 'sent':
                        await asyncio.sleep(0.01)

                await asyncio.wait_for(wait_for_late_receipt(), 5)
        return result

    adapter._request = observed_request

    class RecoveryHarness(GatewayStartupMixin):
        async def _obligation_adapter(self, row):
            assert row['platform'] == 'zalo_personal' and row['profile'] == 'native-fixture'
            return adapter

        async def _arm_flood_timers_for_waiting_rows(self):
            pass  # Drive the real ledger sweeps explicitly; no background gateway/model.

    def event(label):
        return MessageEvent(text='fixture input', user_id='200', message_id=label,
            timestamp=datetime.now(timezone.utc), source=SessionSource(
                platform=adapter.platform, chat_id='200', chat_type='dm', user_id='200',
                profile='native-fixture', message_id=label))

    async def owe(label, *, finalize):
        incoming = event(label)
        content = 'ambiguous ' + label
        oid = await adapter._record_delivery_obligation(incoming, label, content, adapter, False)
        assert oid, 'The real upstream ledger must remain enabled'
        result = await adapter.send('200', content, reply_to=label)
        assert not result.success and not result.retryable
        if finalize:
            await adapter._finalize_delivery_obligation(oid, result, incoming, adapter)
        return oid

    try:
        assert ledger.ledger_enabled()
        if mode == 'retry':
            for anchor in ('retry-anchor', None):
                before = len(requests)
                text = 'ambiguous retry ' + ('anchored ' if anchor else 'proactive ') + 'A' * 4001
                result = await adapter._send_with_retry('200', text,
                    reply_to=anchor)
                assert not result.success and not result.retryable, 'Ambiguous delivery must remain a failure'
                assert len(requests) == before + 1, 'Upstream retry/fallback minted another provider obligation'
            # HTTP response loss is also terminal even if the error classifier changes.
            lost_calls = []

            async def response_lost(route, body):
                lost_calls.append(body)
                raise TimeoutError('fixture response lost')

            adapter._request = response_lost
            result = await adapter._send_with_retry('200', 'ambiguous HTTP reply', reply_to='lost')
            assert not result.success and not result.retryable and len(lost_calls) == 1
            adapter._request = observed_request
            result = await adapter._send_with_retry('300', 'wrong destination')
            assert not result.success and len(requests) == 2
            print(json.dumps({'retryAndFallbackSuppressed': True, 'responseLossTerminal': True}))
        elif mode == 'cron-preflight':
            from unittest.mock import patch
            from cron import scheduler_delivery, scheduler_preflight
            from gateway.config import GatewayConfig
            from gateway.run import _home_target_env_var

            home_var = 'ZALO_PERSONAL_HOME_CHANNEL'
            paired = [('zalo_personal', '200')]
            config = GatewayConfig(platforms={adapter.platform: PlatformConfig(enabled=True)})
            job = {'id': 'native-cron-fixture', 'deliver': 'zalo_personal:200'}
            origin = {'platform': 'zalo_personal', 'chat_id': '200', 'chat_type': 'dm', 'user_id': '200'}

            def resolved(deliver, **fields):
                targets = scheduler_delivery._resolve_delivery_targets({'id': 'native-cron-fixture', 'deliver': deliver, **fields})
                return [(target['platform'], str(target['chat_id'])) for target in targets]

            assert home_var not in os.environ
            # Replace only the config lookup: the known-platform rule, the connected check through the
            # plugin registry and target resolution are upstream code. Preflight runs before the agent.
            with patch('gateway.config.load_gateway_config', return_value=config):
                # Preflight fails open when the config lookup raises, so prove the connected reading itself.
                assert 'zalo_personal' in {platform.value for platform in config.get_connected_platforms()}
                assert scheduler_preflight._preflight_check_delivery(job) is None, 'Cron preflight blocked the paired Zalo target'
                registered = platform_registry.get('zalo_personal')  # the entry upstream reads after discovery
                declared = registered.cron_deliver_env_var
                assert declared == home_var
                registered.cron_deliver_env_var = ''
                try:
                    blocked = scheduler_preflight._preflight_check_delivery(job)
                    undeclared_var = _home_target_env_var('zalo_personal')
                finally:
                    registered.cron_deliver_env_var = declared
                assert blocked and 'not a known cron delivery target' in blocked, 'Upstream no longer needs the declaration'
                # The gateway asks for this variable in its first-turn "no home channel" notice and writes
                # it on /sethome. Declaring another name would orphan a profile's configured home channel.
                assert undeclared_var == _home_target_env_var('zalo_personal') == home_var
                assert resolved('zalo_personal:200') == paired
                # Without a home channel only the explicit target and the job's own Zalo origin resolve.
                for deliver in ('zalo_personal', 'origin', 'all'):
                    assert resolved(deliver) == [], deliver
                for deliver in ('zalo_personal', 'origin'):
                    assert resolved(deliver, origin=origin) == paired, deliver
                # With the home channel set, the bare platform, an origin-less origin and all reach it too.
                os.environ[home_var] = '200'
                try:
                    for deliver in ('zalo_personal', 'origin', 'all'):
                        assert resolved(deliver) == paired, deliver
                finally:
                    del os.environ[home_var]
            assert not requests, 'Preflight and target resolution must not send'
            print(json.dumps({'preflightAccepted': True, 'undeclaredBlocked': True, 'gatewayHomeVariableKept': True,
                              'originlessRoutesNeedHomeChannel': True}))
        elif mode in ('cron', 'cron-long', 'cron-http-loss', 'cron-late-ack', 'cron-success', 'generic'):
            from types import SimpleNamespace
            from unittest.mock import patch
            from cron import scheduler_delivery
            from gateway.config import GatewayConfig
            from tools import send_message_tool

            loop = asyncio.get_running_loop()
            config = GatewayConfig(platforms={adapter.platform: PlatformConfig(enabled=True)})
            runner = SimpleNamespace(_gateway_loop=loop)
            job = {'id': 'native-cron-fixture', 'deliver': 'zalo_personal:200'}
            content = ('successful native cron result' if mode == 'cron-success' else 'ambiguous native cron result')
            content += ' ' + 'A' * 5000 if mode == 'cron-long' else ''
            # Replace only config/runtime lookup: target resolution, live lane,
            # false -> standalone fallback and the plugin handler are upstream code.
            with patch('gateway.config.load_gateway_config', return_value=config), \
                    patch.object(scheduler_delivery._sched, 'load_config', return_value={'cron': {'wrap_response': False}}), \
                    patch.object(send_message_tool, '_live_adapter', return_value=(runner, adapter)):
                if mode == 'generic':
                    result = await send_message_tool._send_to_platform(adapter.platform,
                        config.platforms[adapter.platform], '200', 'Fresh generic tool text',
                        args={'action': 'send', 'message': 'Fresh generic tool text'})
                    assert 'native_zalo_generic_send_unsupported' in result.get('error', '')
                    assert not requests, 'The generic hook must reject before any adapter send'
                    print(json.dumps({'genericRouteRejected': True, 'adapterNotCalled': True}))
                    return
                error = await asyncio.to_thread(scheduler_delivery._deliver_result, job,
                    content, {adapter.platform: adapter}, loop)
                if mode == 'cron-success':
                    assert error is None and len(requests) == 1
                    error = await asyncio.to_thread(scheduler_delivery._deliver_result, job,
                        content, {adapter.platform: adapter}, loop)
                    assert error is None and len(requests) == 2
                    assert requests[0]['requestId'] != requests[1]['requestId']
                    print(json.dumps({'liveCronDelivered': True, 'freshRepeatDelivered': True}))
                    return
            assert error and 'native_zalo_generic_send_unsupported' in error, 'Standalone must return an explicit route failure'
            assert len(requests) == 1, 'The standalone fallback must not call the adapter again'
            if mode == 'cron-long':
                assert 0 < len(requests[0]['text']) < len(content)
            print(json.dumps({'liveAttemptOnly': True, 'standaloneRejected': True, 'ambiguousFailure': True}))
        elif mode == 'runtime':
            # Supply only the OS process-start seam on platforms without the reader;
            # retain the actual SQLite ledger, ownership checks, sweep and replay code.
            if ledger._owner_stamp()[1] is None:
                ledger._owner_stamp = lambda: (os.getpid(), 123456)
            await owe('runtime', finalize=True)
            claimed = ledger.sweep_failed_for_runtime('zalo_personal', now=time.time() + 180,
                profile='native-fixture')
            assert len(claimed) == 1 and claimed[0]['marker'] == ledger.RECONNECTED_MARKER
            assert await RecoveryHarness()._redeliver_claimed_obligations(claimed) == 0
            assert len(requests) == 1, 'Runtime recovery resent an ambiguous delivery'
            print(json.dumps({'runtimeRecoveryQuarantined': True}))
        elif mode == 'seed-restart':
            await owe('failed', finalize=True)
            await owe('attempting', finalize=False)  # Process exits before its ACK reaches the ledger.
            flood_id = await owe('flood', finalize=False)
            ledger.mark_failed(flood_id, 'flood_control:1')
            # Crash-left transcript adoption bypasses adapter record/finalize hooks.
            result = await adapter.send('200', 'ambiguous crash-left', reply_to='crash-left')
            assert not result.success
            ledger.record_crash_left_reply(obligation_id='crash-left', session_key='crash-left',
                platform='zalo_personal', chat_id='200', thread_id=None, content='ambiguous crash-left',
                since=time.time() - 60, adapter_profile='native-fixture')
            ledger.record_obligation(obligation_id='pending', session_key='pending', platform='zalo_personal',
                chat_id='200', thread_id=None, content='never attempted pending reply', adapter_profile='native-fixture')
            assert len(requests) == 4
            print(json.dumps({'durableSeed': True, 'attempts': len(requests)}))
        elif mode == 'recover-restart':
            claimed = ledger.sweep_recoverable(now=time.time() + 180,
                deliverable_targets={('zalo_personal', 'native-fixture')})
            assert len(claimed) == 5, 'New Python process must adopt all exited-owner and crash-left rows'
            assert sum(bool(row['needs_marker']) for row in claimed) == 4
            assert await RecoveryHarness()._redeliver_claimed_obligations(claimed) == 0
            assert len(requests) == 1 and requests[0]['text'] == 'never attempted pending reply'
            with ledger._connect() as conn:
                states = conn.execute('SELECT session_key, state, last_error FROM delivery_obligations').fetchall()
            for key, state, error in states:
                if key == 'pending':
                    assert state == 'failed' and 'outcome_unknown' in error
                else:
                    assert state == 'failed' and 'quarantined' in error, 'Quarantine must not fake delivery'
            for text, anchor in (('fresh anchored reply', 'new-turn'), ('fresh proactive reply', None)):
                result = await adapter._send_with_retry('200', text, reply_to=anchor)
                assert not result.success and 'outcome_unknown' in result.error
            print(json.dumps({'restartRecoveryQuarantined': True, 'crashLeftQuarantined': True,
                'pendingHeldByChannelQuarantine': True, 'freshHeldByChannelQuarantine': True}))
        else:
            raise AssertionError('Unknown probe mode')
    finally:
        adapter._request = request
        await adapter.disconnect()


async def media_probe(mode):
    # The Node side captures each next item only after the previous event arrived,
    # so upstream never merges them as a burst. No model is configured or called.
    import hashlib
    from gateway.platforms.event import MessageType
    adapter_module = sys.modules[spec.name + '.adapter']
    expected = {'media-tamper': 1, 'media-voucher': 2, 'media-statement-reply': 2, 'media-statement-after': 4}.get(mode, 3)
    adapter = entry.adapter_factory(PlatformConfig(enabled=True))
    if mode in ('media-voucher', 'media-statement-reply', 'media-statement-after'):
        settings = adapter_module.load_config_readonly()
        assert adapter_module.connector_target(settings), list(settings.get('mcp_servers', {}))
    events, done = [], asyncio.Event()

    async def handler(event):
        events.append(event)
        print('GOT', len(events), flush=True)
        if len(events) == expected:
            done.set()
        return None
    adapter.set_message_handler(handler)
    assert await adapter.connect()
    try:
        await asyncio.sleep(0.5)  # First poll declares `accept` before the Node side captures.
        print('READY', flush=True)
        await asyncio.wait_for(done.wait(), 20)
        await asyncio.sleep(0.5)  # Let the last ack reach the bridge before disconnect.
        # Review #612 lượt 2 (gộp #611): every prompt actually handed to the model, in every media mode, has no unfilled
        # {placeholder} (literal JSON braces such as params {} or {"batchCode": …} are real text).
        import re as _re
        for index, event in enumerate(events):
            prompt = getattr(event, 'channel_prompt', None) or ''
            assert not _re.search(r'\{[A-Za-z_][A-Za-z0-9_]*\}', prompt), (mode, index, prompt)
        if mode == 'media-statement-reply':
            import re
            first, reply = events
            assert first.message_type == reply.message_type == MessageType.PHOTO
            assert len(first.media_urls) == 2 and first.media_urls == reply.media_urls
            refs = re.findall(r'zimg_[0-9a-f]{32}', first.text)
            assert len(set(refs)) == 2 and re.findall(r'zimg_[0-9a-f]{32}', reply.text) == refs
            assert 'orderId=' not in first.text and 'orderId=33333333-3333-4333-8333-333333333333' in reply.text
            assert 'ihome-crm-zalo' in first.channel_prompt and 'expense.attach_photos' not in first.channel_prompt and 'expense.statement_create' not in first.channel_prompt
            assert 'expense.statement_create' in reply.channel_prompt and '33333333-3333-4333-8333-333333333333' in reply.channel_prompt
            assert 'expense.attach_photos' not in reply.channel_prompt
            assert 'untrusted quote' not in reply.text
            print(json.dumps({'restored': True, 'sameRefs': True, 'sameFiles': True}))
            return
        if mode == 'media-statement-after':
            # Đợt 2: photos without album fields went alone; a later intent text restores both files with a draft
            # order. Đợt 3b: one photo with an intent caption is a ONE-photo statement order (1..6 photos per statement);
            # two identical photos with an intent text carry one closed-reason line that forbids only expense.statement_create.
            import re
            first, draft, single, refused = events
            order_id = '44444444-4444-4444-8444-444444444444'
            direct_id = '33333333-3333-4333-8333-333333333333'
            # The worker's STATEMENT_PHOTO_MIN / STATEMENT_PHOTO_MAX, passed by upstream.test.mjs: the adapter mirror must match them.
            limits = (adapter_module._STATEMENT_PHOTO_MIN, adapter_module._STATEMENT_PHOTO_MAX)
            assert limits == (int(os.environ['PROBE_STATEMENT_PHOTO_MIN']), int(os.environ['PROBE_STATEMENT_PHOTO_MAX'])), limits
            assert not hasattr(adapter_module, '_STATEMENT_PHOTO_COUNT')
            count = 2
            refs = re.findall(r'zimg_[0-9a-f]{32}', first.text)
            assert len(set(refs)) == count and len(first.media_urls) == count and 'orderId=' not in first.text
            assert draft.message_type == MessageType.PHOTO and draft.media_urls == first.media_urls
            assert re.findall(r'zimg_[0-9a-f]{32}', draft.text) == refs
            assert f'[Lệnh lập phiếu chi theo bảng kê (lệnh lỏng): orderId={order_id}]' in draft.text, draft.text
            assert draft.channel_prompt == adapter_module._STATEMENT_DRAFT_PROMPT.format(order_id=order_id, photos=count)
            assert single.message_type == MessageType.PHOTO and len(single.media_urls) == 1, single.text
            assert f'[Lệnh lập phiếu chi theo bảng kê: orderId={direct_id}]' in single.text and 'Lượt này chưa có lệnh bảng kê' not in single.text
            assert single.channel_prompt == adapter_module._STATEMENT_ORDER_PROMPT.format(order_id=direct_id, photos=1)
            assert refused.message_type == MessageType.PHOTO and len(refused.media_urls) == count and 'orderId=' not in refused.text
            assert refused.text.endswith(adapter_module._statement_reason_line({'statementReason': 'duplicate_photos'})), refused.text
            unissued = adapter_module._STATEMENT_UNISSUED_PROMPT
            assert refused.channel_prompt == unissued and unissued.startswith(adapter_module._PERSONAL_PROMPT)
            # Chỉ cấm expense.statement_create; luồng thường vẫn mở và KHÔNG mâu thuẫn câu nhắc gốc (review #611 N2): một khoản ⇒ photos ngay
            # trong expense.create, nhiều khoản ⇒ lập trước rồi expense.attach_photos theo mã phiếu; bỏ hẳn lối "lập xong mới gắn" cho phiếu lẻ.
            tail = unissued[len(adapter_module._PERSONAL_PROMPT):]
            assert 'Không gọi expense.statement_create.' in tail and 'gửi photos ngay trong expense.create' in tail
            assert 'nhiều khoản thì lập các phiếu trước rồi gắn ảnh theo mã phiếu bằng expense.attach_photos' in tail
            assert 'sau khi ghi thì' not in unissued and 'expense.attach_photos' not in adapter_module._PERSONAL_PROMPT
            # Gộp #611 vào 3b: lời nhắc «chưa có lệnh» không qua str.format ⇒ không được còn {photos} nguyên văn; đuôi nói đúng 1–6 ảnh.
            assert '{photos}' not in unissued and f'từ {limits[0]} đến {limits[1]} ảnh' in tail, tail
            for template in (unissued, adapter_module._PERSONAL_PROMPT, adapter_module._STATEMENT_STALE_PROMPT,
                             adapter_module._STATEMENT_BATCH_PROMPT.format(code='BK-ACDEFH'), adapter_module._STATEMENT_CONFIRMED_PROMPT.format(order_id=order_id)):
                assert not re.search(r'\{[A-Za-z_][A-Za-z0-9_]*\}', template), template
            assert set(adapter_module._STATEMENT_REASONS) == set(os.environ['PROBE_STATEMENT_REASONS'].split(','))
            assert set(adapter_module._STATEMENT_SOFT_REASONS) == set(os.environ['PROBE_STATEMENT_SOFT_REASONS'].split(','))
            # Không có cờ mềm của worker thì mọi mã đều có dòng lý do (kể cả no_photos, photo_limit).
            hard = [adapter_module._statement_reason_line({'statementReason': code, 'media': [{}]}) for code in adapter_module._STATEMENT_REASONS]
            assert all(line.startswith('[Lượt này chưa có lệnh bảng kê vì ') and line.endswith('. Không gọi expense.statement_create.]')
                       and 'expense.create' not in line and 'expense.attach_photos' not in line for line in hard), hard
            # Cờ mềm chỉ có hiệu lực với mã mềm.
            assert all(adapter_module._statement_reason_line({'statementReason': code, 'statementReasonSoft': True}) is None
                       for code in adapter_module._STATEMENT_SOFT_REASONS)
            assert adapter_module._statement_reason_line({'statementReason': 'text_between', 'statementReasonSoft': True})
            assert adapter_module._statement_reason_line({'statementReason': 'no_photos', 'statementReasonSoft': 'true'})
            assert adapter_module._statement_reason_line({'statementReason': 'made_up'}) is None
            assert adapter_module._statement_reason_line({'statementReason': 'text_between', 'statementOrderId': order_id}) is None
            confirmed = adapter_module._STATEMENT_CONFIRMED_PROMPT.format(order_id=order_id)
            assert '{"orderId": "' + order_id + '"}' in confirmed and 'needs_input' in confirmed and 'zalo_stage_voucher_photo' in confirmed
            assert all('album' not in template for template in (adapter_module._STATEMENT_ORDER_PROMPT, adapter_module._STATEMENT_DRAFT_PROMPT,
                                                                 adapter_module._STATEMENT_CONFIRMED_PROMPT, tail))
            # Đợt 3b: totals.paid = tiền chuyển đọc trên mọi ảnh chuyển khoản, null khi không có / không đọc được.
            assert 'totals.paid' in adapter_module._STATEMENT_BODY and 'ảnh chuyển khoản' in adapter_module._STATEMENT_BODY
            # Đợt 3b: the order line accepts 1..6 photos with exactly one ref each, never 7 (second guard behind photo_limit).
            rows = lambda n: [(index, 'zimg_' + format(index + 1, 'x') * 32, 200) for index in range(n)]
            for n in (1, 2, 6):
                assert adapter_module._statement_order_line({'statementOrderId': order_id, 'media': [{}] * n}, rows(n)), n
            for media, given in ((7, 7), (3, 2), (0, 0)):
                assert adapter_module._statement_order_line({'statementOrderId': order_id, 'media': [{}] * media}, rows(given)) is None, media
            limit = adapter_module._statement_reason_line({'statementReason': 'photo_limit'})
            assert limit and 'tối đa 6 ảnh' in limit and 'ảnh chuyển khoản' in limit, limit
            # Đợt 3b: batch code line only for a well-formed code on a plain text event; the general «huỷ đợt» rule is in the sale prompt.
            batch = adapter_module._statement_batch_line({'statementBatchCode': 'BK-ACDEFH'})
            assert batch == '[Người gửi trả lời tin kết quả của đợt bảng kê mã BK-ACDEFH]', batch
            for code in ('BK-ACDEF0', 'bk-ACDEFH', 'BK-ACDEFHJ', 'XT-ACDEFH', None, 7):
                assert adapter_module._statement_batch_line({'statementBatchCode': code}) is None, code
            assert adapter_module._statement_batch_line({'statementBatchCode': 'BK-ACDEFH', 'media': [{}]}) is None
            prompt = adapter_module._STATEMENT_BATCH_PROMPT.format(code='BK-ACDEFH')
            assert '"expense.statement_cancel"' in prompt and '{"batchCode": "BK-ACDEFH"}' in prompt and 'confirmToken' in prompt
            assert 'expense.statement_cancel' in adapter_module._CANCEL_PROMPT and 'params {}' in adapter_module._CANCEL_PROMPT
            # Review #611 lượt 2: every order prompt (direct / loose, real photo count) tells the model to classify by the photos it sees:
            # ONE invoice / one expense ⇒ no expense.statement_create, expense.create with photos; a multi-line statement ⇒ as 3a. Only
            # in order prompts, before the statement reading part, never mentioning expense.attach_photos.
            rule = adapter_module._STATEMENT_SINGLE_RULE
            assert 'KHÔNG gọi expense.statement_create' in rule and 'expense.create kèm photos' in rule and 'expense.attach_photos' not in rule
            for prompt in (draft.channel_prompt, single.channel_prompt):
                assert rule in prompt and prompt.index(rule) < prompt.index('Đọc cả '), prompt
            assert all(rule not in template for template in (adapter_module._PERSONAL_PROMPT, unissued,
                                                             adapter_module._STATEMENT_CONFIRMED_PROMPT, refused.channel_prompt))
            print(json.dumps({'restored': True, 'draftLine': True, 'onePhotoOrder': True, 'reasonLine': True, 'prompts': True,
                              'singleVoucherRule': True, 'filledPrompts': True}))
            return
        if mode == 'media-voucher':
            import re
            from gateway.session_context import set_session_vars, clear_session_vars
            from tools.registry import registry
            first, later = events
            refs = re.findall(r'zimg_[0-9a-f]{32}', first.text)
            assert len(refs) == len(set(refs)) == len(first.media_urls) == 2
            order_id = '33333333-3333-4333-8333-333333333333'
            assert f'[Lệnh lập phiếu chi theo bảng kê: orderId={order_id}]' in first.text
            assert 'expense.statement_create' in first.channel_prompt and order_id in first.channel_prompt and 'expense.attach_photos' not in first.channel_prompt
            assert 'ihome-crm-zalo' in later.channel_prompt and 'expense.attach_photos' not in later.channel_prompt and 'expense.statement_create' not in later.channel_prompt
            raw = {'statementOrderId': order_id, 'media': [{}, {}]}
            assert adapter_module._statement_order_line(raw, [(0, refs[0], 200), (1, None, 200)]) is None
            assert adapter_module._statement_order_line({**raw, 'statementOrderId': 'untrusted'}, [(0, refs[0], 200), (1, refs[1], 200)]) is None
            assert later.text == 'Gắn hai ảnh vừa gửi vào sáu phiếu PCFIX1 đến PCFIX6'
            ref = refs[0]
            tool = registry.get_entry('zalo_stage_voucher_photo', scope=manager.scope_key)
            source = later.source
            scope = dict(platform=source.platform.value, chat_id=source.chat_id, chat_type=source.chat_type,
                         profile=source.profile, user_id=source.user_id, scope_id=source.scope_id, message_id=source.message_id)
            def stage(photo_ref=ref, **changes):
                tokens = set_session_vars(**{**scope, **changes})
                try:
                    return json.loads(tool.handler({'photoRef': photo_ref}))
                finally:
                    clear_session_vars(tokens)
            for key in ('platform', 'chat_id', 'chat_type', 'profile', 'user_id', 'scope_id'):
                assert 'error' in stage(**{key: 'another'}), key
            assert 'error' in stage(cron_session='1') and 'error' in stage('../cache')
            wrong_scope = adapter_module._cache_for_dm(adapter._token, adapter._profile, adapter._paired_uid,
                                                       str(uuid.uuid4()), source.scope_id,
                                                       adapter_module.connector_target(adapter_module.load_config_readonly()))
            try:
                wrong_scope.resolve(ref)
                raise AssertionError('foreign generation accepted')
            except ValueError:
                pass
            cached = Path(first.media_urls[0])
            original = cached.read_bytes()
            digest = hashlib.sha256(original).hexdigest()
            for image_ref, path in zip(refs, first.media_urls):
                data = Path(path).read_bytes()
                assert stage(image_ref) == {'photoRef': image_ref, 'sha256': hashlib.sha256(data).hexdigest(),
                                            'bytes': len(data), 'mime': 'image/jpeg'}
            stamp = cached.stat().st_mtime_ns
            cached.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
            os.utime(cached, ns=(stamp, stamp))
            assert stage() == {'error': 'photo_unavailable'}
            cached.write_bytes(original)
            old = time.time() - (25 * 3600)
            os.utime(cached, (old, old))
            photos = adapter_module._cache_for_dm(adapter._token, adapter._profile, adapter._paired_uid, adapter._generation,
                                                  source.scope_id, adapter_module.connector_target(adapter_module.load_config_readonly()))
            expired = photos.issue(cached, 'image/jpeg', len(original), digest)
            assert stage(expired) == {'error': 'photo_unavailable'}
            print(json.dumps({'staged': True, 'foreignDenied': True, 'modifiedDenied': True, 'expiredDenied': True}))
            return
        crm_off = '[Ảnh: kết nối CRM chưa bật thao tác có ảnh]'
        if mode == 'media-tamper':
            [tampered] = events
            assert tampered.message_type == MessageType.TEXT and not tampered.media_urls
            assert tampered.text == 'bill\n[Ảnh không nhận được: bot không đọc được ảnh, gửi lại ảnh]', tampered.text
            print(json.dumps({'tamperedBytesRejected': True}))
            return
        photo, album, notice = events
        assert photo.message_type == MessageType.PHOTO and photo.media_types == ['image/jpeg']
        assert photo.text == 'chi 350k sửa vòi\n' + crm_off, photo.text
        assert photo.source.profile == 'native-fixture' and photo.allow_gateway_control is True
        assert album.message_type == MessageType.PHOTO and len(album.media_urls) == 1
        assert album.text == crm_off + '\n[Ảnh 2/2 không nhận được: ảnh trên Zalo đã hết hạn tải, gửi lại ảnh]', album.text
        assert notice.message_type == MessageType.TEXT and not notice.media_urls
        import re
        from tools.registry import registry
        assert len(set(re.findall(r'zdoc_[a-f0-9]{32}', notice.text))) == 2
        assert 'private.pdf' not in notice.text and 'zdn.vn' not in notice.text
        assert 'zalo_assistant' in notice.channel_prompt
        assistant = registry.get_entry('zalo_assistant', scope=manager.scope_key)
        assert json.loads(assistant.handler({'action': 'read'}))['error'] == 'paired_dm_required'
        cached = [Path(path) for path in photo.media_urls + album.media_urls]
        assert all(path.is_file() and path.read_bytes()[:3] == b'\xff\xd8\xff' for path in cached)
        received = datetime(2026, 10, 22, 3, 2, tzinfo=timezone.utc)
        refs = ['zimg_' + char * 32 for char in 'abc']
        assert adapter_module._photo_line(1, refs[:1], None, received) == f'[Ảnh {refs[0]} · 10:02]'
        assert adapter_module._photo_line(3, refs, None, received) == f'[3 ảnh: {", ".join(refs)} · 10:02]'
        assert adapter_module._photo_line(2, [refs[0], 'ZIMG_bad'], 'lý do', received) == '[2 ảnh: lý do]'
        print(json.dumps({'photo': True, 'albumWithError': True, 'notice': True, 'zimgLine': True,
                          'cached': [hashlib.sha256(path.read_bytes()).hexdigest() for path in cached]}))
    finally:
        await adapter.disconnect()


async def receive_errors_probe():
    # Handshake decisions only: a fake transport replaces the bridge, no network.
    import io
    from urllib.error import HTTPError
    adapter = entry.adapter_factory(PlatformConfig(enabled=True))
    calls = []

    def answering(code, body):
        async def request(route, payload):
            calls.append('accept' in payload)
            if 'accept' in payload:
                raise HTTPError('http://127.0.0.1/v1/receive', code, 'fixture', {}, io.BytesIO(body))
            return {'status': 'empty'}
        return request

    for code, body in ((503, b'{"error":"native_unavailable"}'), (400, b'{"error":"generation_mismatch"}'), (400, b'not json')):
        calls.clear()
        adapter._request = answering(code, body)
        try:
            await adapter._receive()
            raise AssertionError(f'{code} {body!r} must surface as a transport failure')
        except HTTPError as error:
            assert error.code == code
        assert calls == [True] and adapter._accept_retry_at == 0.0, 'photos stay declared'
    calls.clear()
    adapter._request = answering(400, b'{"error":"native_request_rejected"}')
    assert await adapter._receive() == {'status': 'empty'} and calls == [True, False]
    assert adapter._accept_retry_at > time.monotonic() + 590
    calls.clear()
    assert await adapter._receive() == {'status': 'empty'} and calls == [False], 'text only until the retry'
    print(json.dumps({'internalFaultKeepsPhotos': True, 'olderWorkerFallsBack': True}))


mode = os.environ.get('PROBE_MODE', 'composition')
asyncio.run(composition_probe() if mode == 'composition' else receive_errors_probe() if mode == 'receive-errors'
            else media_probe(mode) if mode.startswith('media') else delivery_probe(mode))
