echo '<a><b x="1">hi</b></a>' > a.xml; xmlwf a.xml; echo '<a><b></a>' > b.xml; xmlwf b.xml | grep mismatched
