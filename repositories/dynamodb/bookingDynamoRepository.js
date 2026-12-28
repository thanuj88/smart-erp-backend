const { TransactWriteCommand, GetCommand, PutCommand, UpdateCommand, DeleteCommand } = require('@aws-sdk/lib-dynamodb');
const BaseDynamoRepository = require('./baseDynamoRepository');
const ENTITY = require('../entityTypes');

class BookingDynamoRepository extends BaseDynamoRepository {
  constructor() {
    super(ENTITY.BOOKING);
  }

  async list(tenantId) {
    return this.queryByTenant(tenantId, {
      sort: (a, b) => String(a.starts_at || '').localeCompare(String(b.starts_at || '')),
    });
  }

  slotItem(tenantId, sk, booking) {
    return {
      PK: this.pk(tenantId),
      SK: sk,
      entityType: ENTITY.SLOT,
      tenantId: String(tenantId),
      booking_id: String(booking.id),
      resource_id: String(booking.resource_id),
    };
  }

  putSlot(tenantId, sk, booking) {
    return {
      Put: {
        TableName: this.tableName,
        Item: this.slotItem(tenantId, sk, booking),
        ConditionExpression: 'attribute_not_exists(PK)',
      },
    };
  }

  deleteSlot(tenantId, sk) {
    return {
      Delete: {
        TableName: this.tableName,
        Key: { PK: this.pk(tenantId), SK: sk },
      },
    };
  }

  /** Shared slots count people instead of locking the whole slot. */
  countSlot(tenantId, sk, booking, delta) {
    const people = Math.max(1, Number(booking.slot_people ?? booking.people) || 1);
    const capacity = Math.max(people, Number(booking.capacity) || people);
    const update = {
      TableName: this.tableName,
      Key: { PK: this.pk(tenantId), SK: sk },
      UpdateExpression: 'ADD #used :delta SET entityType = :type, tenantId = :tenant, resource_id = :resource, #capacity = :capacity',
      ExpressionAttributeNames: { '#used': 'used', '#capacity': 'capacity' },
      ExpressionAttributeValues: {
        ':delta': delta * people,
        ':type': ENTITY.SLOT,
        ':tenant': String(tenantId),
        ':resource': String(booking.resource_id),
        ':capacity': capacity,
      },
    };
    if (delta > 0) {
      update.ConditionExpression = 'attribute_not_exists(#used) OR #used <= :max';
      update.ExpressionAttributeValues[':max'] = capacity - people;
    }
    return { Update: update };
  }

  takeSlot(tenantId, sk, booking) {
    return String(sk).startsWith('SLOTCAP#')
      ? this.countSlot(tenantId, sk, booking, 1)
      : this.putSlot(tenantId, sk, booking);
  }

  releaseSlot(tenantId, sk, booking) {
    return String(sk).startsWith('SLOTCAP#')
      ? this.countSlot(tenantId, sk, booking, -1)
      : this.deleteSlot(tenantId, sk);
  }

  updateAction(tenantId, id, data, condition, conditionValues = {}) {
    const names = {};
    const values = { ':updatedAt': new Date().toISOString() };
    const sets = ['updatedAt = :updatedAt'];
    Object.entries(data).forEach(([key, value], index) => {
      if (['PK', 'SK', 'entityType', 'tenantId', 'entityId', 'id'].includes(key)) return;
      const name = `#f${index}`;
      const placeholder = `:f${index}`;
      names[name] = key;
      values[placeholder] = value;
      sets.push(`${name} = ${placeholder}`);
    });
    return {
      Update: {
        TableName: this.tableName,
        Key: { PK: this.pk(tenantId), SK: this.sk(id) },
        UpdateExpression: `SET ${sets.join(', ')}`,
        ...(Object.keys(names).length ? { ExpressionAttributeNames: names } : {}),
        ExpressionAttributeValues: { ...values, ...conditionValues },
        ConditionExpression: condition || 'attribute_exists(PK)',
      },
    };
  }

  async commit(transactItems) {
    if (!transactItems.length) return;
    if (transactItems.length > 100) {
      throw Object.assign(new Error('That booking covers too many time slots'), { status: 400 });
    }
    try {
      await this.client.send(new TransactWriteCommand({ TransactItems: transactItems }));
    } catch (error) {
      if (error.name !== 'TransactionCanceledException') throw error;
      const reasons = error.CancellationReasons || [];
      const index = reasons.findIndex((reason) => reason?.Code === 'ConditionalCheckFailed');
      const failed = transactItems[index];
      const counted = failed?.Update?.Key?.SK;
      if (counted && String(counted).startsWith('SLOTCAP#')) {
        const slot = await this.client.send(
          new GetCommand({ TableName: this.tableName, Key: failed.Update.Key })
        );
        const capacity = Number(slot.Item?.capacity) || 0;
        const used = Number(slot.Item?.used) || 0;
        const available = Math.max(0, capacity - used);
        const left = available === 1 ? '1 place is left' : `${available} places are left`;
        throw Object.assign(new Error(`That time is full. ${left}.`), {
          status: 409,
          available,
          capacity,
        });
      }
      const sk = failed?.Put?.Item?.SK;
      if (!sk || !String(sk).startsWith('SLOT#')) throw error;

      const existing = await this.client.send(
        new GetCommand({
          TableName: this.tableName,
          Key: { PK: failed.Put.Item.PK, SK: sk },
        })
      );
      const bookingId = existing.Item?.booking_id;
      const tenantId = existing.Item?.tenantId;
      const booking = bookingId && tenantId != null ? await this.getById(tenantId, bookingId) : null;
      throw Object.assign(new Error('That time is already booked'), {
        status: 409,
        booking: booking
          ? {
              id: booking.id,
              resource_id: booking.resource_id,
              starts_at: booking.starts_at,
              planned_ends_at: booking.planned_ends_at,
              status: booking.status,
              customer_name: booking.customer_name || null,
            }
          : null,
      });
    }
  }

  async createWithSlots(tenantId, id, data, slotSks) {
    const record = this.toRecord(tenantId, id, { ...data, id: String(id), slot_sks: slotSks });
    const actions = [
      {
        Put: {
          TableName: this.tableName,
          Item: record,
          ConditionExpression: 'attribute_not_exists(PK) AND attribute_not_exists(SK)',
        },
      },
      ...slotSks.map((sk) => this.takeSlot(tenantId, sk, { ...data, id })),
    ];
    await this.commit(actions);
    return this.fromRecord(record);
  }

  deleteWithSlots(tenantId, booking) {
    return this.commit([
      {
        Delete: {
          TableName: this.tableName,
          Key: { PK: this.pk(tenantId), SK: this.sk(booking.id) },
          ConditionExpression: 'attribute_exists(PK)',
        },
      },
      ...(booking.slot_sks || []).map((sk) => this.releaseSlot(tenantId, sk, booking)),
    ]);
  }

  resizeSharedSlot(tenantId, sk, booking, peopleDelta) {
    const update = {
      TableName: this.tableName,
      Key: { PK: this.pk(tenantId), SK: sk },
      UpdateExpression: 'ADD #used :delta SET entityType = :type, tenantId = :tenant, resource_id = :resource, #capacity = :capacity',
      ExpressionAttributeNames: { '#used': 'used', '#capacity': 'capacity' },
      ExpressionAttributeValues: {
        ':delta': peopleDelta,
        ':type': ENTITY.SLOT,
        ':tenant': String(tenantId),
        ':resource': String(booking.resource_id),
        ':capacity': Math.max(peopleDelta, Number(booking.capacity) || peopleDelta),
      },
    };
    if (peopleDelta > 0) {
      update.ConditionExpression = 'attribute_exists(#used) AND #used <= :max';
      update.ExpressionAttributeValues[':max'] = update.ExpressionAttributeValues[':capacity'] - peopleDelta;
    }
    return { Update: update };
  }

  async replaceSlots(tenantId, booking, data, nextSlotSks, condition, conditionValues) {
    const previous = new Set(booking.slot_sks || []);
    const next = new Set(nextSlotSks);
    const updatedBooking = { ...booking, ...data };
    const actions = [
      this.updateAction(tenantId, booking.id, { ...data, slot_sks: nextSlotSks }, condition, conditionValues),
    ];
    for (const sk of previous) {
      if (!next.has(sk)) actions.push(this.releaseSlot(tenantId, sk, booking));
    }
    for (const sk of next) {
      if (!previous.has(sk)) actions.push(this.takeSlot(tenantId, sk, booking));
    }
    const previousPeople = Number(booking.slot_people ?? booking.people) || 1;
    const nextPeople = Number(updatedBooking.slot_people ?? updatedBooking.people) || 1;
    if (previousPeople !== nextPeople) {
      for (const sk of previous) {
        if (next.has(sk) && String(sk).startsWith('SLOTCAP#')) {
          actions.push(this.resizeSharedSlot(tenantId, sk, updatedBooking, nextPeople - previousPeople));
        }
      }
    }
    await this.commit(actions);
    return this.getById(tenantId, booking.id);
  }

  /**
   * One checkout key per session, so a retry books the same sale instead of a second one.
   * Returns the key that won.
   */
  async claimCheckout(tenantId, id, key) {
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: { PK: this.pk(tenantId), SK: this.sk(id) },
          UpdateExpression: 'SET checkout_key = :key, updatedAt = :now',
          ConditionExpression: 'attribute_not_exists(checkout_key) OR checkout_key = :key',
          ExpressionAttributeValues: {
            ':key': key,
            ':now': new Date().toISOString(),
          },
        })
      );
      return key;
    } catch (error) {
      if (error.name !== 'ConditionalCheckFailedException') throw error;
      const current = await this.getById(tenantId, id);
      if (!current?.checkout_key) throw error;
      return current.checkout_key;
    }
  }

  checkinSk(code) {
    return `CHECKIN#${code}`;
  }

  /** Hold a tag until available_at. A code whose hold has ended can be taken again. */
  async claimCheckinCode(tenantId, code, bookingId, nowIso, availableAt) {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            PK: this.pk(tenantId),
            SK: this.checkinSk(code),
            entityType: ENTITY.CHECKIN,
            tenantId: String(tenantId),
            code,
            booking_id: String(bookingId),
            issued_at: nowIso,
            available_at: availableAt,
          },
          ConditionExpression: 'attribute_not_exists(SK) OR available_at <= :now',
          ExpressionAttributeValues: { ':now': nowIso },
        })
      );
      return true;
    } catch (error) {
      if (error.name === 'ConditionalCheckFailedException') return false;
      throw error;
    }
  }

  async releaseCheckinCode(tenantId, code, bookingId) {
    try {
      await this.client.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: { PK: this.pk(tenantId), SK: this.checkinSk(code) },
          ConditionExpression: 'booking_id = :booking',
          ExpressionAttributeValues: { ':booking': String(bookingId) },
        })
      );
    } catch (error) {
      if (error.name !== 'ConditionalCheckFailedException') throw error;
    }
  }

  async listCheckinCodes(tenantId) {
    return this.queryByTenant(tenantId, { skPrefix: 'CHECKIN#' });
  }
}

module.exports = new BookingDynamoRepository();
