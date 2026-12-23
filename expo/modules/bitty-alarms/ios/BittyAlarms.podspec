Pod::Spec.new do |s|
  s.name = 'BittyAlarms'
  s.version = '1.0.0'
  s.summary = 'iPhone alarm scheduling for Bitty'
  s.author = 'Bitty'
  s.homepage = 'https://github.com/belcrod5/bitty'
  s.license = 'MIT'
  s.platforms = { :ios => '16.4' }
  s.source = { git: '' }
  s.static_framework = true
  s.swift_version = '5.9'
  s.dependency 'ExpoModulesCore'
  s.weak_frameworks = 'AlarmKit'
  s.source_files = '**/*.swift'
end
