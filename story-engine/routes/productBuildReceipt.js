import { json } from '../lib/miniRouter.js';
import {
  ProductBuildDirectiveValidationError,
  ProductBuildReceiptReadbackError,
  ProductBuildIdempotencyConflictError,
  isFounderControlRoomProductController,
  readProductBuildReceipt,
} from '../lib/productBuildControl.js';

export default function registerProductBuildReceiptRoute(router, db) {
  router.get('/api/control-room/product-build/receipt/:idempotencyKeyHash/:directiveHash', (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    if (!isFounderControlRoomProductController(req.auth)) {
      return json(res, 403, { error: 'founder_control_room_controller_required' });
    }

    let readback;
    try {
      readback = readProductBuildReceipt(db, req.params?.idempotencyKeyHash, req.params?.directiveHash);
    } catch (error) {
      if (error instanceof ProductBuildDirectiveValidationError) {
        return json(res, 400, { error: 'invalid_product_build_receipt_lookup' });
      }
      if (error instanceof ProductBuildIdempotencyConflictError) {
        return json(res, 409, {
          error: 'product_build_idempotency_conflict',
          mutation_retry_allowed: false,
          readback_retry_allowed: false,
        });
      }
      if (error instanceof ProductBuildReceiptReadbackError) {
        return json(res, 409, {
          error: 'product_build_receipt_ambiguous',
          mutation_retry_allowed: false,
          readback_retry_allowed: false,
        });
      }
      console.error(JSON.stringify({
        level: 'error',
        event: 'product_build_receipt_readback_failed',
        request_id: req.request_id,
        error_name: error instanceof Error ? error.name : 'Error',
      }));
      return json(res, 500, { error: 'product_build_receipt_readback_failed' });
    }

    if (!readback) {
      return json(res, 404, {
        error: 'product_build_receipt_not_found',
        mutation_retry_allowed: false,
        readback_retry_allowed: true,
      });
    }

    return json(res, 200, {
      receipt: readback.receipt,
      readback: {
        source: 'storyengine-event-log',
        read_only: true,
        event_log_outcome_verified: true,
        product_goal_outcome_verified: false,
        directive_hash: readback.receipt.directiveHash,
        idempotency_key_hash: readback.receipt.idempotencyKeyHash,
        event_id: readback.eventId,
        event_created_at: readback.eventCreatedAt,
        event_identity: readback.eventIdentity,
      },
    });
  });
}
