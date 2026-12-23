// 定时休眠与定时唤醒计划：与 PC 服务进程共享的线格式。

class SleepSchedule {
  final bool enabled;
  final String mode; // 'countdown' | 'daily'
  final int countdownMinutes;
  final String? dailyAt;
  final bool hibernate;

  const SleepSchedule({
    this.enabled = false,
    this.mode = 'countdown',
    this.countdownMinutes = 30,
    this.dailyAt,
    this.hibernate = false,
  });

  factory SleepSchedule.fromJson(Map<String, dynamic> json) => SleepSchedule(
        enabled: json['enabled'] as bool? ?? false,
        mode: json['mode'] as String? ?? 'countdown',
        countdownMinutes: (json['countdown_minutes'] as num?)?.toInt() ?? 30,
        dailyAt: json['daily_at'] as String?,
        hibernate: json['hibernate'] as bool? ?? false,
      );

  Map<String, dynamic> toJson() => {
        'enabled': enabled,
        'mode': mode,
        'countdown_minutes': countdownMinutes,
        'daily_at': dailyAt,
        'hibernate': hibernate,
      };
}

class WakeSchedule {
  final bool enabled;
  final String? dailyAt;

  const WakeSchedule({this.enabled = false, this.dailyAt});

  factory WakeSchedule.fromJson(Map<String, dynamic> json) => WakeSchedule(
        enabled: json['enabled'] as bool? ?? false,
        dailyAt: json['daily_at'] as String?,
      );

  Map<String, dynamic> toJson() => {
        'enabled': enabled,
        'daily_at': dailyAt,
      };
}

class PowerSchedule {
  final SleepSchedule sleep;
  final WakeSchedule wake;

  const PowerSchedule({this.sleep = const SleepSchedule(), this.wake = const WakeSchedule()});

  factory PowerSchedule.fromJson(Map<String, dynamic> json) => PowerSchedule(
        sleep: json['sleep'] is Map
            ? SleepSchedule.fromJson(Map<String, dynamic>.from(json['sleep'] as Map))
            : const SleepSchedule(),
        wake: json['wake'] is Map
            ? WakeSchedule.fromJson(Map<String, dynamic>.from(json['wake'] as Map))
            : const WakeSchedule(),
      );

  Map<String, dynamic> toJson() => {
        'sleep': sleep.toJson(),
        'wake': wake.toJson(),
      };
}

class PowerScheduleStatus {
  final PowerSchedule schedule;
  final int? nextSleepAt;
  final int? nextWakeAt;

  const PowerScheduleStatus({
    required this.schedule,
    this.nextSleepAt,
    this.nextWakeAt,
  });

  factory PowerScheduleStatus.fromJson(Map<String, dynamic> json) =>
      PowerScheduleStatus(
        schedule: json['schedule'] is Map
            ? PowerSchedule.fromJson(Map<String, dynamic>.from(json['schedule'] as Map))
            : const PowerSchedule(),
        nextSleepAt: (json['next_sleep_at'] as num?)?.toInt(),
        nextWakeAt: (json['next_wake_at'] as num?)?.toInt(),
      );
}
