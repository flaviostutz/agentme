"""The two search attributes that sessions are found by."""

from temporalio.api.enums.v1 import IndexedValueType
from temporalio.api.operatorservice.v1 import AddSearchAttributesRequest, ListSearchAttributesRequest
from temporalio.client import Client
from temporalio.common import SearchAttributeKey
from temporalio.service import RPCError, RPCStatusCode

GOAL_ATTRIBUTE = SearchAttributeKey.for_keyword("SrGoal")
LABELS_ATTRIBUTE = SearchAttributeKey.for_keyword_list("SrLabels")
_TYPES = {
    GOAL_ATTRIBUTE.name: IndexedValueType.INDEXED_VALUE_TYPE_KEYWORD,
    LABELS_ATTRIBUTE.name: IndexedValueType.INDEXED_VALUE_TYPE_KEYWORD_LIST,
}


async def ensure_search_attributes(client: Client) -> None:
    """Register the attributes when missing. Raises when they cannot be used.

    Without them a worker would fail every workflow task that writes a label, so it must not start.
    """
    existing = await _existing(client)
    if missing := {name: kind for name, kind in _TYPES.items() if name not in existing}:
        request = AddSearchAttributesRequest(namespace=client.namespace, search_attributes=missing)
        try:
            await client.operator_service.add_search_attributes(request)
        except RPCError as error:
            if error.status is not RPCStatusCode.ALREADY_EXISTS:
                msg = f"register the search attributes {sorted(missing)} in namespace {client.namespace}: {error}"
                raise RuntimeError(msg) from error
        existing = await _existing(client)
    wrong = sorted(name for name, kind in _TYPES.items() if existing.get(name, kind) != kind)
    if wrong:
        msg = f"search attributes {wrong} of namespace {client.namespace} have another type"
        raise RuntimeError(msg)


async def _existing(client: Client) -> dict[str, int]:
    request = ListSearchAttributesRequest(namespace=client.namespace)
    try:
        answer = await client.operator_service.list_search_attributes(request)
    except RPCError as error:
        if error.status in (RPCStatusCode.PERMISSION_DENIED, RPCStatusCode.UNIMPLEMENTED):
            # a hosted namespace where attributes are registered by its administrator
            return {}
        raise
    return dict(answer.custom_attributes)
