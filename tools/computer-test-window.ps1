# The window tools/test-computer-host.cjs practises on.
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object Windows.Forms.Form -Property @{ Text = $(if ($args[0]) { $args[0] } else { 'Bloub test window' }); Width = 640; Height = 520; StartPosition = 'CenterScreen'; TopMost = $false }
function Add-Control($type, $props) {
  $control = New-Object "Windows.Forms.$type" -Property $props
  $form.Controls.Add($control)
  $control
}
$name = Add-Control TextBox @{ AccessibleName = 'Name'; Text = 'old'; Left = 20; Top = 20; Width = 400 }
$secret = Add-Control TextBox @{ AccessibleName = 'Secret'; Text = 'hunter2'; Left = 20; Top = 60; Width = 400; UseSystemPasswordChar = $true }
$notes = Add-Control TextBox @{ AccessibleName = 'Notes'; Left = 20; Top = 100; Width = 400; Height = 90; Multiline = $true; AcceptsReturn = $true }
$remember = Add-Control CheckBox @{ Text = 'Remember me'; Left = 20; Top = 200; Width = 200 }
$status = Add-Control Label @{ Text = 'Nothing yet'; Left = 240; Top = 204; Width = 300 }
$save = Add-Control Button @{ Text = 'Save'; Left = 20; Top = 240; Width = 120 }
$counter = Add-Control Button @{ Text = 'Counter'; Left = 160; Top = 240; Width = 120 }
$events = Add-Control Label @{ Text = 'none'; Left = 300; Top = 244; Width = 150 }
$volume = Add-Control TrackBar @{ AccessibleName = 'Volume'; Left = 20; Top = 290; Width = 400; Minimum = 0; Maximum = 10; Value = 0 }
$script:saves = 0; $script:rights = 0; $script:doubles = 0; $script:last = [datetime]::MinValue
$save.Add_Click({ $script:saves++; $status.Text = "Saved $script:saves" })
$counter.Add_MouseDown({
  if ($_.Button -eq 'Right') { $script:rights++; $events.Text = "right $script:rights" }
  else {
    if (([datetime]::Now - $script:last).TotalMilliseconds -lt [Windows.Forms.SystemInformation]::DoubleClickTime) { $script:doubles++; $events.Text = "double $script:doubles" }
    $script:last = [datetime]::Now
  }
})
$script:wheel = 0
$counter.Add_MouseWheel({ $script:wheel += $_.Delta; $events.Text = "wheel $script:wheel" })
$menu = New-Object Windows.Forms.ContextMenuStrip
[void]$menu.Items.Add('Copy it')
$menu.Items[0].Add_Click({ $status.Text = 'copied' })
$save.ContextMenuStrip = $menu
$ask = Add-Control Button @{ Text = 'Ask me'; Left = 460; Top = 240; Width = 120 }
$ask.Add_Click({ $status.Text = "answer $([Windows.Forms.MessageBox]::Show($form, 'Really?', 'A question', 'YesNo'))" })
$choice = Add-Control ComboBox @{ AccessibleName = 'Color'; Left = 460; Top = 20; Width = 140; DropDownStyle = 'DropDownList' }
[void]$choice.Items.AddRange(@('red', 'green', 'blue'))
[Windows.Forms.Application]::Run($form)
