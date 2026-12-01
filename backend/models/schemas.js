/**
 * Zinnia 2026 — Data Models & Schemas
 */

export class TeamMemberModel {
  constructor({
    id,
    team_id,
    name,
    email,
    phone,
    passport_token,
    is_leader = false,
    food_collected = false,
    passport_issued_at = null,
    passport_sent_at = null,
    food_collected_at = null,
  }) {
    this.id = id;
    this.team_id = team_id;
    this.name = name;
    this.email = email;
    this.phone = phone;
    this.passport_token = passport_token;
    this.is_leader = is_leader;
    this.food_collected = food_collected;
    this.passport_issued_at = passport_issued_at;
    this.passport_sent_at = passport_sent_at;
    this.food_collected_at = food_collected_at;
  }

  toDict() {
    return { ...this };
  }
}

export class TeamModel {
  constructor({
    team_id,
    team_name,
    college,
    department,
    year,
    registered_events,
    payment = false,
    members = null,
  }) {
    this.team_id = team_id;
    this.team_name = team_name;
    this.college = college;
    this.department = department;
    this.year = year;
    this.registered_events = registered_events;
    this.payment = payment;
    this.members = members;
  }

  toDict() {
    return {
      ...this,
      members: Array.isArray(this.members)
        ? this.members.map((m) => (typeof m?.toDict === 'function' ? m.toDict() : m))
        : this.members,
    };
  }
}

export class AttendanceModel {
  constructor({
    team_id,
    member_id,
    participant_name,
    college,
    checkin_type,
    scanned_by,
    location,
    passport_token_used = null,
    event_id = null,
    event_name = null,
    scanned_at = null,
  }) {
    this.team_id = team_id;
    this.member_id = member_id;
    this.participant_name = participant_name;
    this.college = college;
    this.checkin_type = checkin_type;
    this.scanned_by = scanned_by;
    this.location = location;
    this.passport_token_used = passport_token_used;
    this.event_id = event_id;
    this.event_name = event_name;
    this.scanned_at = scanned_at;
  }

  toDict() {
    return { ...this };
  }
}

export class PassportDispatchModel {
  constructor({
    member_id,
    channel,
    status = 'PENDING',
    provider_ref = null,
    error_message = null,
    sent_at = null,
  }) {
    this.member_id = member_id;
    this.channel = channel;
    this.status = status;
    this.provider_ref = provider_ref;
    this.error_message = error_message;
    this.sent_at = sent_at;
  }

  toDict() {
    return { ...this };
  }
}
